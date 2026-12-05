"""Teacher assistance shares club locks with student selection and invitation responses."""
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.models import Account, AuditLog, ClubMembership, TeacherAssistance
from app.models.enums import AccountType, ClubRole, ClubStatus, MembershipStatus, AcademicYearStatus
from app.services.academic_year_write_guard import lock_club_for_year_write, require_completion_window_open
from app.services.club_registration import ClubRequestError
from app.services.representative_applications import selected_representative_account_id
from app.services.operation_receipts import find_receipt, stage_receipt
from app.services.academic_years import require_admin_school
from app.services.sessions import database_now


def current_teacher(db, club):
    return db.scalar(select(ClubMembership.id).where(
        ClubMembership.club_id == club.id, ClubMembership.role == ClubRole.TEACHER_REP,
        ClubMembership.status.in_((MembershipStatus.ACTIVE, MembershipStatus.PENDING))))


def stage_assistance(db, club, requester, request_id):
    request = TeacherAssistance(id=request_id, club_id=club.id, requested_by=requester.id, status="PENDING")
    db.add(request)
    db.add(AuditLog(actor_account_id=requester.id, action="TEACHER_ASSISTANCE_REQUESTED",
                    entity_type="club", entity_id=str(club.id)))
    return request


def request_assistance(db, student, club_id, key):
    try:
        locked = lock_club_for_year_write(db, student.school_id, club_id)
        if not locked:
            raise ClubRequestError(404, "Club not found.")
        club, year = locked
        if year.status != AcademicYearStatus.ACTIVE:
            raise ClubRequestError(409, "Academic year is not active.")
        member = db.scalar(select(ClubMembership.id).where(
            ClubMembership.club_id == club.id, ClubMembership.account_id == student.id,
            ClubMembership.role == ClubRole.STUDENT_REP, ClubMembership.status == MembershipStatus.ACTIVE))
        eligible = member if club.status == ClubStatus.ACTIVE else (
            club.created_by == student.id or selected_representative_account_id(db, club) == student.id)
        if not eligible or club.status not in (ClubStatus.PENDING, ClubStatus.ACTIVE):
            raise ClubRequestError(403, "Permission denied.")
        request_id = uuid5(NAMESPACE_URL, f"clubos:teacher-help:{club.id}:{student.id}:{key}")
        existing = db.get(TeacherAssistance, request_id)
        if existing:
            return {"id": existing.id, "status": existing.status}
        require_completion_window_open(db, year, ClubRequestError)
        if current_teacher(db, club) or db.scalar(select(TeacherAssistance.id).where(
                TeacherAssistance.club_id == club.id, TeacherAssistance.status.in_(("PENDING", "INVITED")))):
            raise ClubRequestError(409, "A teacher invitation or assistance request already exists.")
        request = stage_assistance(db, club, student, request_id)
        db.commit()
        return {"id": request.id, "status": request.status}
    except Exception:
        db.rollback()
        raise


def resolve_assistance(db, admin, club_id, request_id, teacher_id, decline, key):
    try:
        school = require_admin_school(db, admin)
        locked = lock_club_for_year_write(db, school, club_id)
        if not locked:
            raise ClubRequestError(404, "Club not found.")
        club, year = locked
        if year.status != AcademicYearStatus.ACTIVE:
            raise ClubRequestError(409, "Academic year is not active.")
        request = db.scalar(select(TeacherAssistance).where(
            TeacherAssistance.id == request_id, TeacherAssistance.club_id == club.id).with_for_update())
        if not request:
            raise ClubRequestError(404, "Request not found.")
        operation = uuid5(NAMESPACE_URL, f"clubos:teacher-help-review:{admin.id}:{request.id}:{key}")
        payload = {"teacher": str(teacher_id) if teacher_id else None, "decline": decline}
        if find_receipt(db, operation, "TEACHER_ASSISTANCE_REVIEWED", payload, ClubRequestError):
            return {"id": request.id, "status": request.status}
        now = require_completion_window_open(db, year, ClubRequestError)
        if request.status != "PENDING" or club.status not in (ClubStatus.PENDING, ClubStatus.ACTIVE):
            raise ClubRequestError(409, "This request is no longer awaiting assignment.")
        if decline:
            request.status = "DECLINED"
            request.resolved_at = now
        else:
            teacher = db.scalar(select(Account).where(
                Account.id == teacher_id, Account.school_id == school,
                Account.account_type == AccountType.TEACHER, Account.is_active).with_for_update(read=True))
            if not teacher:
                raise ClubRequestError(404, "Teacher unavailable.")
            if current_teacher(db, club):
                raise ClubRequestError(409, "A current teacher invitation already exists.")
            membership = ClubMembership(id=uuid5(NAMESPACE_URL, f"clubos:assisted-invitation:{operation}"),
                club_id=club.id, account_id=teacher.id, role=ClubRole.TEACHER_REP,
                status=MembershipStatus.PENDING, start_date=now.date())
            db.add(membership)
            db.flush()
            request.membership_id = membership.id
            request.status = "INVITED"
        stage_receipt(db, operation, "TEACHER_ASSISTANCE_REVIEWED", payload)
        db.add(AuditLog(actor_account_id=admin.id, action="TEACHER_ASSISTANCE_REVIEWED",
                       entity_type="club", entity_id=str(club.id), details={"outcome": request.status}))
        db.commit()
        return {"id": request.id, "status": request.status}
    except Exception:
        db.rollback()
        raise

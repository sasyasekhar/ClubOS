from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.models import Account, AuditLog, ClubMembership, School
from app.models.enums import AcademicYearStatus, AccountType, ClubRole, ClubStatus, MembershipStatus
from app.services.academic_year_write_guard import lock_club_for_year_write, require_completion_window_open
from app.services.club_registration import ClubRequestError
from app.services.operation_receipts import find_receipt, stage_receipt


def authorize_club_appearance(db, student: Account, club_id):
    if student.account_type != AccountType.STUDENT or not student.is_active or student.school_id is None:
        raise ClubRequestError(403, "Permission denied.")
    locked = lock_club_for_year_write(db, student.school_id, club_id)
    if locked is None:
        raise ClubRequestError(404, "Club not found.")
    club, year = locked
    member = db.scalar(select(ClubMembership.id).where(
        ClubMembership.club_id == club.id, ClubMembership.account_id == student.id,
        ClubMembership.role == ClubRole.STUDENT_REP, ClubMembership.status == MembershipStatus.ACTIVE,
    ))
    if not member:
        raise ClubRequestError(403, "An active student representative is required.")
    if (club.status != ClubStatus.ACTIVE or year.status != AcademicYearStatus.ACTIVE
            or not db.scalar(select(School.is_active).where(School.id == club.school_id))):
        raise ClubRequestError(409, "This club cannot change its appearance.")
    require_completion_window_open(db, year, ClubRequestError)
    return club


def update_appearance(db, student: Account, club_id, appearance, key):
    club = authorize_club_appearance(db, student, club_id)
    payload = appearance.model_dump()
    operation = uuid5(NAMESPACE_URL, f"clubos:club-appearance:{student.id}:{club.id}:{key}")
    action = "CLUB_APPEARANCE_UPDATED"
    if find_receipt(db, operation, action, payload, ClubRequestError) is not None:
        return appearance
    if (club.icon_key, club.colour_key) != (appearance.icon_key, appearance.colour_key):
        club.icon_key = appearance.icon_key
        club.colour_key = appearance.colour_key
        db.add(AuditLog(id=operation, actor_account_id=student.id, action=action, entity_type="club",
                        entity_id=str(club.id), details=payload))
    stage_receipt(db, operation, action, payload)
    db.commit()
    return appearance

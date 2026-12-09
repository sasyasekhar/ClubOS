
from datetime import date
from uuid import UUID, NAMESPACE_URL, uuid5

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.account import Account
from app.models.audit_log import AuditLog
from app.models.club import Club
from app.models.club_membership import ClubMembership
from app.models.school import School
from app.models.enums import (
    AccountType,
    ClubStatus,
    ClubRole,
    MembershipStatus,
)
from app.schemas.club import ClubRegistrationRequest
from app.services.operation_receipts import find_receipt, stage_receipt
from app.services.academic_year_write_guard import lock_academic_year_for_write, require_completion_window_open


class ClubRequestError(Exception):
    def __init__(self, status_code: int, detail: str | dict[str, str]):
        self.status_code = status_code
        self.detail = detail
        super().__init__(detail)


def response_for(club: Club, teacher_id: UUID):
    return {
        "id": club.id,
        "school_id": club.school_id,
        "academic_year_id": club.academic_year_id,
        "status": club.status,
        "teacher_account_id": teacher_id,
    }


def existing_request(db, club, student, data):
    payload = data.model_dump(mode="json")
    receipt = find_receipt(db, club.id, "CLUB_REGISTRATION_REQUESTED", payload, ClubRequestError)
    if receipt is None and data.appearance and data.appearance.model_dump() != {"icon_key":"users-round", "colour_key":"forest"}:
        raise ClubRequestError(409, "Idempotency key was used for another request.")
    original_teacher = db.scalar(
        select(ClubMembership.account_id)
        .where(
            ClubMembership.club_id == club.id,
            ClubMembership.role == ClubRole.TEACHER_REP,
        )
        .order_by(
            ClubMembership.created_at.asc(),
            ClubMembership.id.asc(),
        )
        .limit(1)
    )

    from app.models.teacher_assistance import TeacherAssistance
    if db.get(TeacherAssistance, uuid5(NAMESPACE_URL, f"clubos:registration-help:{club.id}")):
        original_teacher = None
    if (
        club.created_by != student.id
        or club.school_id != student.school_id
        or club.name != data.name
        or club.description != data.description
        or club.category != data.category
        or original_teacher != data.teacher_account_id
    ):
        raise ClubRequestError(
            409, "Idempotency key was used for another request."
        )

    return response_for(club, original_teacher)


def register_club(
    db: Session,
    student: Account,
    data: ClubRegistrationRequest,
    idempotency_key: UUID,
):
    if (
        student.account_type != AccountType.STUDENT
        or not student.is_active
        or student.school_id is None
    ):
        raise ClubRequestError(403, "Permission denied.")

    # A stable ID prevents duplicate inserts for the same request.
    club_id = uuid5(
        NAMESPACE_URL,
        f"clubos:club-registration:{student.id}:{idempotency_key}",
    )

    existing_query = select(Club).where(Club.id == club_id, Club.school_id == student.school_id)
    existing = db.scalar(existing_query)
    if existing is not None:
        return existing_request(db, existing, student, data)

    # Take the club's school foreign-key lock before the year lock.
    school_active = db.scalar(
        select(School.is_active)
        .where(School.id == student.school_id)
        .with_for_update(read=True, key_share=True, of=School)
    )
    if not school_active:
        raise ClubRequestError(403, "School is inactive.")

    year = lock_academic_year_for_write(db, student.school_id)
    if year is None:
        # A concurrent request may have committed before the year closed.
        existing = db.scalar(existing_query)
        if existing is not None:
            return existing_request(db, existing, student, data)
        raise ClubRequestError(
            409, "An active academic year is required."
        )

    teacher = db.scalar(
        select(Account).where(
            Account.id == data.teacher_account_id,
            Account.school_id == student.school_id,
            Account.account_type == AccountType.TEACHER,
            Account.is_active.is_(True),
        )
    )
    if teacher is None and not data.request_teacher:
        raise ClubRequestError(
            404, "Selected teacher is not available."
        )

    appearance = data.appearance.model_dump() if data.appearance else {}
    club = Club(
        id=club_id,
        school_id=student.school_id,
        academic_year_id=year.id,
        created_by=student.id,
        name=data.name,
        description=data.description,
        category=data.category,
        status=ClubStatus.PENDING,
        **appearance,
    )

    # Teacher selection is pending until the later
    # representative invitation/acceptance workflow.
    membership = None
    if teacher is not None:
        membership = ClubMembership(club_id=club_id, account_id=teacher.id,
            role=ClubRole.TEACHER_REP, status=MembershipStatus.PENDING, start_date=date.today())

    audit = AuditLog(
        actor_account_id=student.id,
        action="CLUB_REGISTRATION_REQUESTED",
        entity_type="club",
        entity_id=str(club_id),
        details={"teacher_account_id": str(teacher.id) if teacher else None, **appearance},
    )

    try:
        require_completion_window_open(db, year, ClubRequestError)
        stage_receipt(db, club_id, "CLUB_REGISTRATION_REQUESTED", data.model_dump(mode="json"))
        db.add_all([club, audit])
        db.flush()
        if membership:
            db.add(membership)
        else:
            from app.services.teacher_assistance import stage_assistance
            stage_assistance(db, club, student, uuid5(NAMESPACE_URL, f"clubos:registration-help:{club.id}"))
        db.commit()
    except IntegrityError as exc:
        db.rollback()

        # Another request may have committed the same ID.
        existing = db.scalar(existing_query)
        if existing is not None:
            return existing_request(db, existing, student, data)

        raise ClubRequestError(
            409, "Club request could not be completed."
        ) from exc
    except Exception:
        db.rollback()
        raise

    return response_for(club, teacher.id if teacher else None)

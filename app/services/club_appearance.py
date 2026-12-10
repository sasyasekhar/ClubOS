from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import func, select

from app.models import Account, AuditLog, Club, ClubMembership, School
from app.models.enums import AcademicYearStatus, AccountType, ClubRole, ClubStatus, MembershipStatus
from app.services.academic_year_write_guard import lock_club_for_year_write, require_completion_window_open
from app.services.club_registration import ClubRequestError
from app.services.operation_receipts import find_receipt, stage_receipt
from app.schemas.club import ClubEditableFields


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


def edit_club(db, student: Account, club_id, edit, key):
    club = authorize_club_appearance(db, student, club_id)
    operation = uuid5(NAMESPACE_URL, f"clubos:edit-club:{student.id}:{club.id}:{key}")
    action = "CLUB_DETAILS_UPDATED"
    payload = edit.model_dump()
    current = ClubEditableFields.model_validate(club, from_attributes=True)
    if find_receipt(db, operation, action, payload, ClubRequestError) is not None:
        return current
    if current != edit.expected:
        raise ClubRequestError(409, "Club details changed elsewhere. Reopen Edit club and try again.")
    if edit.changes.name != current.name:
        # Serialize renames to the same case-insensitive name in this school year.
        name = func.lower(edit.changes.name)
        namespace = f"clubos:club-name:{club.school_id}:{club.academic_year_id}:"
        db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(func.concat(namespace, name), 0))))
        duplicate = db.scalar(select(Club.id).where(
            Club.school_id == club.school_id, Club.academic_year_id == club.academic_year_id,
            Club.id != club.id, func.lower(Club.name) == name,
        ).limit(1))
        if duplicate is not None:
            raise ClubRequestError(409, "Another club in this academic year already uses that name.")
    changes = {field: value for field, value in edit.changes.model_dump().items()
               if getattr(club, field) != value}
    for field, value in changes.items():
        setattr(club, field, value)
    if changes:
        db.add(AuditLog(id=operation, actor_account_id=student.id, action=action, entity_type="club",
                        entity_id=str(club.id), details={"changed_fields": list(changes)}))
    stage_receipt(db, operation, action, payload)
    db.commit()
    return edit.changes

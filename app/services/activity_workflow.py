
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.academic_year import AcademicYear
from app.models.account import Account
from app.models.school import School
from app.models.club_membership import ClubMembership
from app.models.activity import Activity
from app.models.activity_revision import ActivityRevision
from app.models.audit_log import AuditLog
from app.models.enums import (
    AccountType,
    ClubStatus,
    ClubRole,
    MembershipStatus,
    ActivityRevisionStatus,
)
from app.schemas.activity import ActivityDraftCreate
from app.services.academic_year_write_guard import lock_club_for_year_write, require_completion_window_open
from app.services.activity_drafts import ActivityError, require_active_activity_year
from app.services.history_retention import RETENTION_PERIOD


def response_for(revision):
    return {
        "activity_id": revision.activity_id,
        "revision_id": revision.id,
        "revision_number": revision.revision_number,
        "status": revision.status,
        "edit_version": revision.edit_version,
    }


def authorized_student_activity(
    db: Session,
    student: Account,
    club_id: UUID,
    activity_id: UUID,
) -> tuple[Activity, AcademicYear]:
    if (
        student.account_type != AccountType.STUDENT
        or not student.is_active
        or student.school_id is None
    ):
        raise ActivityError(403, "Permission denied.")

    locked = lock_club_for_year_write(db, student.school_id, club_id)
    if locked is None:
        raise ActivityError(404, "Club not found.")
    club, year = locked

    if club.status != ClubStatus.ACTIVE:
        raise ActivityError(409, "Club is not active.")

    school = db.get(School, club.school_id)

    if school is None or not school.is_active:
        raise ActivityError(409, "Academic year is not active.")

    is_rep = db.scalar(
        select(ClubMembership.id).where(
            ClubMembership.club_id == club.id,
            ClubMembership.account_id == student.id,
            ClubMembership.role == ClubRole.STUDENT_REP,
            ClubMembership.status == MembershipStatus.ACTIVE,
        )
    )

    if is_rep is None:
        raise ActivityError(403, "Permission denied.")

    activity = db.scalar(
        select(Activity).where(
            Activity.id == activity_id,
            Activity.club_id == club.id,
        )
    )

    if activity is None:
        raise ActivityError(404, "Activity not found.")
    return activity, year


def authorized_revision(
    db: Session,
    student: Account,
    club_id: UUID,
    activity_id: UUID,
    revision_id: UUID,
) -> tuple[ActivityRevision, AcademicYear]:
    activity, year = authorized_student_activity(db, student, club_id, activity_id)

    revision = db.scalar(
        select(ActivityRevision)
        .where(
            ActivityRevision.id == revision_id,
            ActivityRevision.activity_id == activity.id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )

    if revision is None:
        raise ActivityError(404, "Revision not found.")

    require_active_activity_year(db, year)
    return revision, year


def previous_publication(activity_id: UUID):
    # Approval sets superseded_at only on the publication it replaces. The
    # selection includes purged and expired rows so callers never fall back.
    return select(ActivityRevision).where(
        ActivityRevision.activity_id == activity_id,
        ActivityRevision.status == ActivityRevisionStatus.APPROVED,
        ActivityRevision.is_published.is_(False),
        ActivityRevision.superseded_at.is_not(None),
    ).order_by(ActivityRevision.superseded_at.desc(), ActivityRevision.revision_number.desc()).limit(1)


def recovery_deadline(superseded_at: datetime) -> datetime:
    return superseded_at.astimezone(timezone.utc) + RETENTION_PERIOD


def edit_activity_draft(
    db: Session,
    student: Account,
    club_id: UUID,
    activity_id: UUID,
    revision_id: UUID,
    data: ActivityDraftCreate,
):
    try:
        revision, year = authorized_revision(
            db, student, club_id, activity_id, revision_id
        )

        values = data.model_dump()
        changed_fields = [
            field for field, value in values.items()
            if getattr(revision, field) != value
        ]

        # Identical PUT requests do not produce additional writes.
        if revision.status == ActivityRevisionStatus.DRAFT and not changed_fields:
            return response_for(revision)

        saved_at = require_completion_window_open(db, year, ActivityError)
        if revision.status != ActivityRevisionStatus.DRAFT:
            raise ActivityError(409, "Revision is not editable.")

        for field, value in values.items():
            setattr(revision, field, value)

        revision.edit_version += 1
        revision.last_saved_at = saved_at
        db.add(AuditLog(
            actor_account_id=student.id,
            action="ACTIVITY_DRAFT_UPDATED",
            entity_type="activity_revision",
            entity_id=str(revision.id),
            details={"changed_fields": changed_fields},
        ))

        db.commit()
        return response_for(revision)

    except Exception:
        db.rollback()
        raise


def submit_activity_draft(
    db: Session,
    student: Account,
    club_id: UUID,
    activity_id: UUID,
    revision_id: UUID,
):
    try:
        revision, year = authorized_revision(
            db, student, club_id, activity_id, revision_id
        )

        # A repeated submission is a successful no-op.
        if revision.status == ActivityRevisionStatus.PENDING:
            return response_for(revision)

        submitted_at = require_completion_window_open(db, year, ActivityError)
        if revision.status != ActivityRevisionStatus.DRAFT:
            raise ActivityError(409, "Revision cannot be submitted.")

        from pydantic import ValidationError
        try:
            ActivityDraftCreate(title=revision.title, description=revision.description,
                                activity_date=revision.activity_date, category=revision.category)
        except ValidationError as exc:
            raise ActivityError(422, "Add a title, description and activity date before submitting.") from exc
        revision.status = ActivityRevisionStatus.PENDING
        revision.submitted_at = submitted_at

        db.add(AuditLog(
            actor_account_id=student.id,
            action="ACTIVITY_SUBMITTED",
            entity_type="activity_revision",
            entity_id=str(revision.id),
            details={"activity_id": str(activity_id)},
        ))

        db.commit()
        return response_for(revision)

    except Exception:
        db.rollback()
        raise


def autosave_activity(db, student, club_id, activity_id, revision_id, data, key):
    from uuid import NAMESPACE_URL, uuid5
    from app.services.operation_receipts import find_receipt, stage_receipt
    try:
        revision, year = authorized_revision(db, student, club_id, activity_id, revision_id)
        saved_at = require_completion_window_open(db, year, ActivityError)
        if revision.status != ActivityRevisionStatus.DRAFT:
            raise ActivityError(409, "This draft is no longer editable.")
        operation = uuid5(NAMESPACE_URL, f"clubos:autosave:{student.id}:{revision.id}:{key}")
        payload = data.model_dump(mode="json")
        if find_receipt(db, operation, "ACTIVITY_AUTOSAVED", payload, ActivityError):
            if revision.edit_version != data.expected_version + 1:
                raise ActivityError(409, "This draft has newer changes.")
            return response_for(revision)
        if revision.edit_version != data.expected_version:
            raise ActivityError(409, "This draft was edited elsewhere. Reload before saving more changes.")
        values = data.model_dump(exclude={"expected_version"})
        for field, value in values.items():
            setattr(revision, field, value)
        revision.edit_version += 1
        revision.last_saved_at = saved_at
        stage_receipt(db, operation, "ACTIVITY_AUTOSAVED", payload)
        db.commit()
        return response_for(revision)
    except Exception:
        db.rollback()
        raise

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import Select, and_, or_, select, tuple_
from sqlalchemy.orm import Session

from app.models.academic_year import AcademicYear
from app.models.account import Account
from app.models.activity import Activity
from app.models.activity_attachment import ActivityAttachment
from app.models.activity_revision import ActivityRevision
from app.models.club import Club
from app.models.enums import AcademicYearStatus, AccountType, ActivityRevisionStatus, ClubStatus
from app.models.school import School
from app.schemas.academic_year import AcademicYearResponse
from app.schemas.academic_year_history import AcademicYearHistoryPage, HistoricalActivityPage
from app.schemas.activity import PublishedActivity
from app.services.academic_years import AcademicYearError, require_admin_school
from app.services.activity_drafts import ActivityError


HISTORICAL_YEAR_STATUSES = (AcademicYearStatus.CLOSED, AcademicYearStatus.ARCHIVED)


def publication_school(db: Session, viewer: Account) -> UUID:
    if (
        viewer.account_type not in (AccountType.STUDENT, AccountType.TEACHER, AccountType.SCHOOL_ADMIN)
        or not viewer.is_active
        or viewer.school_id is None
    ):
        raise ActivityError(403, "Permission denied.")

    if viewer.account_type == AccountType.SCHOOL_ADMIN:
        try:
            return require_admin_school(db, viewer)
        except AcademicYearError as exc:
            raise ActivityError(exc.status_code, exc.detail) from exc

    if not db.scalar(select(School.is_active).where(School.id == viewer.school_id)):
        raise ActivityError(403, "School is inactive.")
    return viewer.school_id


def _publications(school_id: UUID, *, include_private=None) -> Select:
    published = and_(
        ActivityRevision.status == ActivityRevisionStatus.APPROVED, ActivityRevision.is_published,
        ActivityRevision.title.is_not(None), ActivityRevision.description.is_not(None),
        ActivityRevision.activity_date.is_not(None),
    )
    visible = published if include_private is None else or_(published, include_private)
    return (
        select(
            ActivityRevision.activity_id,
            ActivityRevision.id.label("revision_id"),
            ActivityRevision.revision_number,
            Club.id.label("club_id"),
            Club.name.label("club_name"), Club.icon_key, Club.colour_key,
            ActivityRevision.title,
            ActivityRevision.description,
            ActivityRevision.category,
            ActivityRevision.activity_date,
        )
        .select_from(ActivityRevision)
        .join(Activity, Activity.id == ActivityRevision.activity_id)
        .join(Club, Club.id == Activity.club_id)
        .join(AcademicYear, and_(
            AcademicYear.id == Club.academic_year_id,
            AcademicYear.school_id == Club.school_id,
        ))
        .where(
            AcademicYear.school_id == school_id,
            Club.status == ClubStatus.ACTIVE,
            visible,
            ActivityRevision.content_purged_at.is_(None),
            ActivityRevision.superseded_at.is_(None),
        )
        .order_by(ActivityRevision.activity_date.desc(), ActivityRevision.id.desc())
    )


def list_published_activities(db: Session, viewer: Account, limit: int = 20, *, activity_scope=None):
    school_id = publication_school(db, viewer)
    query = _publications(school_id).where(AcademicYear.status == AcademicYearStatus.ACTIVE)
    if activity_scope is not None:
        query = query.where(activity_scope)
    return [dict(row) for row in db.execute(query.limit(limit)).mappings()]


def publication_detail(db, viewer, club_id, activity_id, revision_id, attachments_after=None):
    query = _publications(publication_school(db, viewer)).where(
        Club.id == club_id, Activity.id == activity_id, ActivityRevision.id == revision_id,
    )
    row = db.execute(query.with_for_update(read=True, of=ActivityRevision)).mappings().one_or_none()
    if row is None:
        raise ActivityError(404, "Publication not found.")
    files = select(
        ActivityAttachment.id, ActivityAttachment.file_name, ActivityAttachment.file_type,
    ).where(ActivityAttachment.revision_id == revision_id, ActivityAttachment.scan_passed_at.is_not(None))
    if attachments_after:
        files = files.where(ActivityAttachment.id > attachments_after)
    limit = 20
    attachments = db.execute(files.order_by(ActivityAttachment.id).limit(limit + 1)).mappings().all()
    return {**row, "attachments": {"items": [dict(file) for file in attachments[:limit]],
                                   "next_cursor": attachments[limit - 1].id if len(attachments) > limit else None}}


def _cursor_key(after: str) -> tuple[date, UUID]:
    day, separator, identifier = after.partition("/")
    try:
        if not separator or len(day) != 10 or len(identifier) != 36:
            raise ValueError
        return date.fromisoformat(day), UUID(identifier)
    except ValueError as exc:
        raise ActivityError(422, "Invalid pagination cursor.") from exc


def list_historical_academic_years(
    db: Session, viewer: Account, limit: int, after: str | None,
) -> AcademicYearHistoryPage:
    school_id = publication_school(db, viewer)
    query = select(AcademicYear).where(
        AcademicYear.school_id == school_id,
        AcademicYear.status.in_(HISTORICAL_YEAR_STATUSES),
    )
    if after is not None:
        query = query.where(tuple_(AcademicYear.start_date, AcademicYear.id) < tuple_(*_cursor_key(after)))
    years = db.scalars(query.order_by(AcademicYear.start_date.desc(), AcademicYear.id.desc()).limit(limit + 1)).all()
    items = [AcademicYearResponse.model_validate(year) for year in years[:limit]]
    return AcademicYearHistoryPage(
        items=items,
        next_cursor=f"{items[-1].start_date.isoformat()}/{items[-1].id}" if len(years) > limit else None,
    )


def list_historical_publications(
    db: Session, viewer: Account, year_id: UUID, limit: int, after: str | None,
) -> HistoricalActivityPage:
    school_id = publication_school(db, viewer)
    history_scope = (
        AcademicYear.id == year_id,
        AcademicYear.school_id == school_id,
        AcademicYear.status.in_(HISTORICAL_YEAR_STATUSES),
    )
    if db.scalar(select(AcademicYear.id).where(*history_scope)) is None:
        raise ActivityError(404, "Academic year not found.")

    return _publication_page(db, _publications(school_id).where(*history_scope), limit, after)


def current_publication_page(db: Session, viewer: Account, limit: int, after: str | None, *, club_scope=None):
    query = _publications(publication_school(db, viewer)).where(AcademicYear.status == AcademicYearStatus.ACTIVE)
    if club_scope is not None:
        query = query.where(club_scope)
    # Published revisions can be replaced between requests. The activity's creation key never moves.
    query = query.add_columns(Activity.created_at, AcademicYear.id.label("year_id")).order_by(None)
    if after is not None:
        try:
            year, stamp, activity = after.split("/")
            moment = datetime.fromisoformat(stamp)
            if moment.tzinfo is None:
                raise ValueError
            query = query.where(AcademicYear.id == UUID(year), tuple_(Activity.created_at, Activity.id) < (moment, UUID(activity)))
        except ValueError as exc:
            raise ActivityError(422, "Invalid pagination cursor.") from exc
    rows = db.execute(query.order_by(Activity.created_at.desc(), Activity.id.desc()).limit(limit + 1)).mappings().all()
    cursor = None
    if len(rows) > limit:
        row = rows[limit - 1]
        cursor = f"{row.year_id}/{row.created_at.isoformat()}/{row.activity_id}"
    return HistoricalActivityPage(items=[PublishedActivity.model_validate(row) for row in rows[:limit]], next_cursor=cursor)


def _publication_page(db: Session, query: Select, limit: int, after: str | None) -> HistoricalActivityPage:
    if after is not None:
        query = query.where(tuple_(ActivityRevision.activity_date, ActivityRevision.id) < tuple_(*_cursor_key(after)))
    rows = db.execute(query.limit(limit + 1)).mappings().all()
    items = [PublishedActivity.model_validate(row) for row in rows[:limit]]
    return HistoricalActivityPage(
        items=items,
        next_cursor=f"{items[-1].activity_date.isoformat()}/{items[-1].revision_id}" if len(rows) > limit else None,
    )

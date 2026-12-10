"""School club details and the shared publication/pending activity feed."""
from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, case, false, func, literal, or_, select, tuple_
from sqlalchemy.orm import aliased

from app.models import Account, AcademicYear, Activity, ActivityRevision, Club, ClubMembership
from app.models.enums import AccountType, ClubRole, ClubStatus, MembershipStatus
from app.services.academic_year_write_guard import expired_completion_window
from app.services.activity_drafts import ActivityError
from app.services.activity_feed_selection import current_publication_id, visible_revision_id
from app.services.activity_publications import _publications, current_publication_page, publication_school
from app.services.dashboard import get_dashboard_club
from app.services.history_retention import RETENTION_PERIOD


def _active_membership(viewer, role=None):
    membership = select(ClubMembership.id).where(
        ClubMembership.club_id == Club.id, ClubMembership.account_id == viewer.id,
        ClubMembership.status == MembershipStatus.ACTIVE,
    )
    if role is not None:
        membership = membership.where(ClubMembership.role == role)
    return membership.exists()


def _drafts(club_id):
    return select(ActivityRevision).join(Activity).where(
        Activity.club_id == club_id, ActivityRevision.status == "DRAFT", ActivityRevision.content_purged_at.is_(None),
    )


def club_drafts(db, viewer, club_id, after, limit):
    school = publication_school(db, viewer)
    access = db.execute(select(
        _active_membership(viewer, ClubRole.STUDENT_REP),
        (Club.status == "ACTIVE") & (AcademicYear.status == "ACTIVE") & ~expired_completion_window(AcademicYear.id),
    ).select_from(Club).join(AcademicYear, AcademicYear.id == Club.academic_year_id).where(
        Club.id == club_id, Club.school_id == school, AcademicYear.school_id == school,
    )).one_or_none()
    if access is None:
        raise ActivityError(404, "Club not found.")
    if not all(access):
        raise ActivityError(403, "An active student representative in a writable academic year is required.")
    saved = func.coalesce(ActivityRevision.last_saved_at, ActivityRevision.created_at)
    order = (saved, ActivityRevision.id)
    query = _drafts(club_id).with_only_columns(
        ActivityRevision.id.label("revision_id"), ActivityRevision.activity_id, ActivityRevision.title,
        saved.label("last_saved_at"), ActivityRevision.last_saved_at.is_not(None).label("has_save_timestamp"),
        ActivityRevision.edit_version,
    )
    if after:
        try:
            stamp, revision = after.split("/")
            moment = datetime.fromisoformat(stamp)
            if moment.tzinfo is None:
                raise ValueError
            query = query.where(tuple_(*order) < (moment, UUID(revision)))
        except ValueError as exc:
            raise ActivityError(422, "Invalid draft cursor.") from exc
    rows = db.execute(query.order_by(*(column.desc() for column in order)).limit(limit + 1)).mappings().all()
    last = rows[limit - 1] if len(rows) > limit else None
    return {"items": [dict(row) for row in rows[:limit]],
            "next_cursor": f"{last.last_saved_at.isoformat()}/{last.revision_id}" if last else None}


def recent_activities(db, viewer):
    role = ClubRole.STUDENT_REP if viewer.account_type == AccountType.STUDENT else ClubRole.TEACHER_REP
    own = _active_membership(viewer, role)
    school = publication_school(db, viewer)
    recent = _activity_feed(school, own, viewer.account_type == AccountType.STUDENT, working_scope=own).where(own)
    rows = db.execute(recent.order_by(*(column.desc() for column in FEED_ORDER)).limit(3)).mappings()
    return {"own": [dict(row) for row in rows],
            "own_count": db.scalar(select(func.count()).select_from(recent.subquery())),
            "other": current_publication_page(db, viewer, 3, None, club_scope=~own).items}


FEED_ORDER = (Activity.created_at, Activity.id)


def _activity_feed(school, can_see_pending, can_edit=False, *, working_scope=None):
    if isinstance(can_see_pending, bool):
        can_see_pending = literal(can_see_pending)
    pending = and_(can_see_pending, ActivityRevision.status == "PENDING")
    working_scope = working_scope if working_scope is not None else can_see_pending
    private = pending
    if can_edit:
        other = aliased(ActivityRevision)
        siblings = select(other.id).where(other.activity_id == Activity.id).correlate(Activity)
        latest_status = select(other.status).where(other.activity_id == Activity.id).correlate(Activity).order_by(
            other.revision_number.desc(),
        ).limit(1).scalar_subquery()
        latest_changes = latest_status == "CHANGES_REQUESTED"
        draft = siblings.where(other.status == "DRAFT", other.content_purged_at.is_(None)).order_by(
            other.revision_number.desc(),
        ).limit(1).scalar_subquery()
        pending_review = siblings.where(other.status == "PENDING").exists()
        working = working_scope & ActivityRevision.status.in_(("DRAFT", "CHANGES_REQUESTED"))
        private = or_(pending, working)
        edit = case(
            (working, ActivityRevision.id),
            (ActivityRevision.is_published & ~pending_review & ~latest_changes, draft),
        ).label("edit_revision_id")
        replace = (ActivityRevision.is_published & draft.is_(None) & ~pending_review & ~latest_changes).label("can_replace")
        prior = aliased(ActivityRevision)
        latest_prior = select(prior.id).where(
            prior.activity_id == Activity.id, prior.status == "APPROVED", ~prior.is_published,
            prior.superseded_at.is_not(None),
        ).correlate(Activity).order_by(prior.superseded_at.desc(), prior.revision_number.desc()).limit(1).scalar_subquery()
        recover = (ActivityRevision.is_published & select(other.id).where(
            other.id == latest_prior, other.content_purged_at.is_(None),
            other.superseded_at > func.statement_timestamp() - RETENTION_PERIOD,
        ).exists()).label("can_recover")
    query = _publications(school, include_private=private).where(
        AcademicYear.status == "ACTIVE",
        ActivityRevision.id == visible_revision_id(can_see_pending, working_scope if can_edit else false()),
    ).add_columns(
        ActivityRevision.status, Activity.created_at,
        case((can_see_pending & ~ActivityRevision.is_published, current_publication_id())).label("current_publication_id"),
        can_see_pending.label("viewer_represents_club"),
    ).order_by(None)
    return query.add_columns(edit, replace, recover) if can_edit else query


def club_details(db, viewer, club_id, after, limit):
    school = publication_school(db, viewer)
    role = {AccountType.STUDENT: ClubRole.STUDENT_REP, AccountType.TEACHER: ClubRole.TEACHER_REP}.get(viewer.account_type)
    own = _active_membership(viewer, role)
    club = db.execute(select(
        Club.id, Club.name, Club.description, Club.category, Club.status, Club.icon_key, Club.colour_key,
        (AcademicYear.status == "ACTIVE").label("current"),
        (~expired_completion_window(AcademicYear.id)).label("writable"), own.label("represented"),
    ).join(AcademicYear, AcademicYear.id == Club.academic_year_id).where(Club.id == club_id, Club.school_id == school,
                              AcademicYear.school_id == school)).mappings().one_or_none()
    if club is None:
        raise ActivityError(404, "Club not found.")
    active = club.current and club.status == ClubStatus.ACTIVE
    if not active:
        if viewer.account_type == AccountType.SCHOOL_ADMIN:
            raise ActivityError(404, "Club not found.")
        get_dashboard_club(db, viewer, club_id)
    reps = db.execute(select(ClubMembership.role, Account.full_name).select_from(ClubMembership).join(
        Account, Account.id == ClubMembership.account_id,
    ).where(ClubMembership.club_id == club_id, ClubMembership.status == MembershipStatus.ACTIVE,
            Account.school_id == school, Account.is_active)).all()
    represented = active and club.represented and viewer.account_type in (AccountType.STUDENT, AccountType.TEACHER)
    can_review = represented and club.writable and viewer.account_type == AccountType.TEACHER
    can_edit = represented and club.writable and viewer.account_type == AccountType.STUDENT
    feed = _activity_feed(school, represented, can_edit).where(Club.id == club_id)
    if after:
        try:
            stamp, activity, revision = after.split("/")
            moment = datetime.fromisoformat(stamp)
            if moment.tzinfo is None or int(revision) < 1:
                raise ValueError
            feed = feed.where(tuple_(*FEED_ORDER) < (moment, UUID(activity)))
        except ValueError as exc:
            raise ActivityError(422, "Invalid activity cursor.") from exc
    rows = db.execute(feed.order_by(*(column.desc() for column in FEED_ORDER)).limit(limit + 1)).mappings().all()
    cursor = None
    if len(rows) > limit:
        last = rows[limit - 1]
        cursor = f"{last.created_at.isoformat()}/{last.activity_id}/{last.revision_number}"
    return {"id": club.id, "name": club.name, "description": club.description, "category": club.category,
            "status": club.status, "icon_key": club.icon_key, "colour_key": club.colour_key, "representatives": dict(reps), "represented": represented,
            "can_add": can_edit,
            "draft_count": db.scalar(select(func.count()).select_from(_drafts(club_id).subquery())) if can_edit else None,
            "can_review": can_review,
            "activities": {"items": [dict(row) for row in rows[:limit]], "next_cursor": cursor}}

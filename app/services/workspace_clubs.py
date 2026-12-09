"""School club details and the shared publication/pending activity feed."""
from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, select, tuple_

from app.models import Account, AcademicYear, Activity, ActivityRevision, Club, ClubMembership
from app.models.enums import AccountType, ClubStatus, MembershipStatus
from app.services.academic_year_write_guard import expired_completion_window
from app.services.activity_drafts import ActivityError
from app.services.activity_publications import _publications, current_publication_page, publication_school
from app.services.dashboard import get_dashboard_club


def _active_membership(viewer):
    return select(ClubMembership.id).where(
        ClubMembership.club_id == Club.id, ClubMembership.account_id == viewer.id,
        ClubMembership.status == MembershipStatus.ACTIVE,
    ).exists()


def recent_activities(db, viewer):
    own = _active_membership(viewer)
    school = publication_school(db, viewer)
    recent = _activity_feed(school, own).where(own)
    rows = db.execute(recent.order_by(*(column.desc() for column in FEED_ORDER)).limit(3)).mappings()
    return {"own": [dict(row) for row in rows],
            "other": current_publication_page(db, viewer, 3, None, club_scope=~own).items}


FEED_ORDER = (Activity.created_at, Activity.id, ActivityRevision.revision_number)


def _activity_feed(school, can_see_pending):
    return _publications(school, include_pending=and_(can_see_pending, ActivityRevision.status == "PENDING")).where(
        AcademicYear.status == "ACTIVE",
    ).add_columns(ActivityRevision.status, Activity.created_at).order_by(None)


def club_details(db, viewer, club_id, after, limit):
    school = publication_school(db, viewer)
    own = _active_membership(viewer)
    club = db.execute(select(
        Club.id, Club.name, Club.description, Club.category, Club.status,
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
    feed = _activity_feed(school, represented).where(Club.id == club_id)
    if after:
        try:
            stamp, activity, revision = after.split("/")
            moment = datetime.fromisoformat(stamp)
            if moment.tzinfo is None or int(revision) < 1:
                raise ValueError
            feed = feed.where(tuple_(*FEED_ORDER) < (moment, UUID(activity), int(revision)))
        except ValueError as exc:
            raise ActivityError(422, "Invalid activity cursor.") from exc
    rows = db.execute(feed.order_by(*(column.desc() for column in FEED_ORDER)).limit(limit + 1)).mappings().all()
    cursor = None
    if len(rows) > limit:
        last = rows[limit - 1]
        cursor = f"{last.created_at.isoformat()}/{last.activity_id}/{last.revision_number}"
    return {"id": club.id, "name": club.name, "description": club.description, "category": club.category,
            "status": club.status, "representatives": dict(reps), "represented": represented,
            "can_add": represented and club.writable and viewer.account_type == AccountType.STUDENT,
            "can_review": can_review,
            "activities": {"items": [dict(row) for row in rows[:limit]], "next_cursor": cursor}}

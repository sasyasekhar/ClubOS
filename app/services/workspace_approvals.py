"""Student approval queues. Acknowledgements share the notification read receipts."""
from sqlalchemy import and_, func, or_, select, true
from sqlalchemy.orm import aliased

from app.models import Account, AcademicYear, ActivityRevision, Club, RepresentativeApplication
from app.models.activity_deadline_rejection import ActivityDeadlineRejection
from app.models.activity_review import ActivityReview
from app.models.club_review import ClubReview
from app.models.notification_read import NotificationRead
from app.models.enums import AcademicYearStatus, ActivityRevisionStatus, ClubRole, ClubStatus
from app.services.academic_year_write_guard import expired_completion_window
from app.services.activity_publications import publication_school
from app.services.dashboard import REVISION_FIELDS, _club_revisions


def _read_join(query, viewer, key):
    return query.outerjoin(NotificationRead, and_(NotificationRead.account_id == viewer.id,
                                                  NotificationRead.event_key == key))


def _activities(viewer, status):
    following = aliased(ActivityRevision)
    following_scope = (
        following.activity_id == ActivityRevision.activity_id,
        following.revision_number == ActivityRevision.revision_number + 1,
    )
    resubmitted = select(following.id).where(*following_scope, following.submitted_at.is_not(None)).exists()
    key = func.coalesce(func.nullif(func.concat("activity_decision.", ActivityReview.id), "activity_decision."),
                        func.nullif(func.concat("deadline_rejection.", ActivityDeadlineRejection.revision_id), "deadline_rejection."))
    # The existing notification endpoints authorize and persist reads for these same events.
    reviewer = aliased(Account)
    query = _club_revisions(viewer, ClubRole.STUDENT_REP, *REVISION_FIELDS, key.label("event_key"),
        ActivityDeadlineRejection.reason.label("deadline_reason"), reviewer.full_name.label("reviewer"),
        ActivityReview.reviewed_at, ActivityReview.comments,
        (~expired_completion_window(AcademicYear.id)).label("writable"),
    ).outerjoin(ActivityReview, ActivityReview.revision_id == ActivityRevision.id).outerjoin(
        ActivityDeadlineRejection, ActivityDeadlineRejection.revision_id == ActivityRevision.id,
    ).outerjoin(reviewer, reviewer.id == ActivityReview.actor_account_id).where(
        AcademicYear.status == AcademicYearStatus.ACTIVE, ActivityRevision.superseded_at.is_(None),
        ActivityRevision.status == status,
    )
    if status == ActivityRevisionStatus.CHANGES_REQUESTED:
        query = query.where(~resubmitted)
    if status in (ActivityRevisionStatus.APPROVED, ActivityRevisionStatus.REJECTED):
        query = _read_join(query, viewer, key).where(key.is_not(None), NotificationRead.read_at.is_(None))
    return query, ActivityRevision.id


def _clubs(viewer, school, status):
    latest = select(ClubReview.id, ClubReview.comments).where(ClubReview.club_id == Club.id).order_by(
        ClubReview.reviewed_at.desc(), ClubReview.id.desc(),
    ).limit(1).lateral()
    key = func.concat("club_decision.", latest.c.id)
    selected = select(RepresentativeApplication.id).where(
        RepresentativeApplication.club_id == Club.id, RepresentativeApplication.school_id == school,
        RepresentativeApplication.generation == Club.representative_generation,
        RepresentativeApplication.applicant_account_id == viewer.id, RepresentativeApplication.status == "SELECTED",
    ).exists()
    query = select(Club.id.label("club_id"), Club.name.label("title"), Club.description, Club.category, Club.icon_key, Club.colour_key,
                   latest.c.comments, key.label("event_key")).select_from(Club).join(
        AcademicYear, AcademicYear.id == Club.academic_year_id,
    ).outerjoin(
        latest, true(),
    ).where(
        Club.school_id == school, AcademicYear.status == AcademicYearStatus.ACTIVE, Club.status == status,
        or_(Club.created_by == viewer.id, selected),
    )
    if status in (ClubStatus.ACTIVE, ClubStatus.REJECTED):
        query = _read_join(query, viewer, key).where(latest.c.id.is_not(None), NotificationRead.read_at.is_(None))
    return query, Club.id


def _positions(viewer, school, status):
    app = RepresentativeApplication
    key = func.concat("application_decision.", app.id)
    query = select(app.id, app.club_id, Club.name.label("title"), Club.icon_key, Club.colour_key, app.submitted_at,
                   app.review_comments.label("comments"), key.label("event_key")).join(
        Club, Club.id == app.club_id,
    ).join(AcademicYear, AcademicYear.id == Club.academic_year_id).where(
        app.school_id == school, Club.school_id == school, app.applicant_account_id == viewer.id,
        AcademicYear.status == AcademicYearStatus.ACTIVE, app.generation == Club.representative_generation,
        app.status == status,
    )
    if status in ("SELECTED", "REJECTED"):
        query = _read_join(query, viewer, key).where(NotificationRead.read_at.is_(None))
    return query, app.id


APPROVAL_STATUSES = {
    "activities": ("PENDING", "APPROVED", "CHANGES_REQUESTED", "REJECTED"),
    "clubs": ("PENDING", "ACTIVE", "CHANGES_REQUESTED", "REJECTED"),
    "positions": ("PENDING", "SELECTED", "CHANGES_REQUESTED", "REJECTED"),
}


def approvals(db, viewer, tab, status, after, limit):
    school = publication_school(db, viewer)
    statuses = (status,) if status else APPROVAL_STATUSES[tab]
    sections = {}
    for value in statuses:
        if tab == "activities":
            query, identifier = _activities(viewer, ActivityRevisionStatus(value))
        elif tab == "clubs":
            query, identifier = _clubs(viewer, school, ClubStatus(value))
        else:
            query, identifier = _positions(viewer, school, value)
        if after:
            query = query.where(identifier > after)
        rows = db.execute(query.add_columns(identifier.label("cursor")).order_by(identifier).limit(limit + 1)).mappings().all()
        sections[value] = {"items": [dict(row) for row in rows[:limit]],
                           "next_cursor": rows[limit - 1].cursor if len(rows) > limit else None}
    return sections

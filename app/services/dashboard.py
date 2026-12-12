from typing import TypeVar
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import Select, case, false, func, or_, select, true, tuple_
from sqlalchemy.orm import Session
from sqlalchemy.orm import aliased

from app.models.academic_year import AcademicYear
from app.models.account import Account
from app.models.activity import Activity
from app.models.activity_attachment import ActivityAttachment
from app.models.activity_review import ActivityReview
from app.models.activity_revision import ActivityRevision
from app.models.club import Club
from app.models.school import School
from app.models.club_membership import ClubMembership
from app.models.enums import AcademicYearStatus, AccountType, ActivityRevisionStatus, ClubRole, ClubStatus, MembershipStatus
from app.models.representative_application import RepresentativeApplication
from app.schemas.activity import ActivityAttachmentResponse, PublishedActivity
from app.schemas.dashboard import (
    ActivityReviewHistoryEntry,
    Dashboard,
    DashboardClub,
    DashboardMembership,
    DashboardPage,
    DashboardQuery,
    DashboardRevision,
    DashboardRevisionDetail,
    RevisionDetailQuery,
    StudentDashboard,
    TeacherDashboard,
    TeacherHistoryCursor,
    TeacherHistoryEntry,
    TeacherHistoryPage,
    TeacherPendingRevision,
    TeacherWork,
)
from app.schemas.teacher_invitation import PendingTeacherInvitation
from app.services.activity_drafts import ActivityError
from app.services.academic_year_write_guard import expired_completion_window
from app.services.activity_feed_selection import current_publication_id, visible_revision_id
from app.services.activity_publications import list_published_activities
from app.services.representative_applications import list_student_representative_applications
from app.services.teacher_invitation import list_teacher_invitations


REPRESENTATIVE_ROLES = {AccountType.STUDENT: ClubRole.STUDENT_REP, AccountType.TEACHER: ClubRole.TEACHER_REP}
Item = TypeVar("Item", bound=BaseModel)

REVISION_FIELDS = (
    ActivityRevision.id.label("revision_id"),
    ActivityRevision.activity_id,
    ActivityRevision.revision_number,
    ActivityRevision.status,
    ActivityRevision.is_published,
    ActivityRevision.title,
    ActivityRevision.category,
    ActivityRevision.activity_date,
    ActivityRevision.submitted_at,
    Activity.club_id,
    Club.name.label("club_name"), Club.icon_key, Club.colour_key,
)
REVIEW_FIELDS = (
    ActivityReview.id.label("review_id"),
    ActivityReview.revision_id,
    ActivityRevision.activity_id,
    Activity.club_id,
    ActivityReview.decision,
    ActivityReview.comments,
    ActivityReview.reviewed_at,
    ActivityReview.review_mode,
)


def _viewer_role(viewer: Account) -> ClubRole:
    role = REPRESENTATIVE_ROLES.get(viewer.account_type)
    if role is None or not viewer.is_active or viewer.school_id is None:
        raise ActivityError(403, "Permission denied.")
    return role


def _own_membership(viewer: Account, role: ClubRole):
    return (ClubMembership.club_id == Club.id, ClubMembership.account_id == viewer.id, ClubMembership.role == role)


def _page(
    db: Session, query: Select, identifier, model: type[Item], limit: int, after: UUID | None,
) -> DashboardPage[Item]:
    if after is not None:
        query = query.where(identifier > after)
    rows = db.execute(query.add_columns(identifier.label("cursor")).order_by(identifier).limit(limit + 1)).mappings().all()
    return DashboardPage[model](
        items=[model.model_validate(row) for row in rows[:limit]],
        next_cursor=rows[limit - 1]["cursor"] if len(rows) > limit else None,
    )


def _club_revisions(viewer: Account, role: ClubRole, *columns) -> Select:
    active_membership = select(ClubMembership.id).where(
        *_own_membership(viewer, role), ClubMembership.status == MembershipStatus.ACTIVE,
    ).exists()
    return (
        select(*columns)
        .select_from(ActivityRevision)
        .join(Activity, Activity.id == ActivityRevision.activity_id)
        .join(Club, Club.id == Activity.club_id)
        .join(AcademicYear, AcademicYear.id == Club.academic_year_id)
        .where(Club.school_id == viewer.school_id, Club.status == ClubStatus.ACTIVE, active_membership)
    )


def get_dashboard(db: Session, viewer: Account, query: DashboardQuery) -> Dashboard:
    role = _viewer_role(viewer)
    membership_query = (
        select(
            ClubMembership.id.label("membership_id"), ClubMembership.club_id, Club.name.label("club_name"), Club.icon_key, Club.colour_key,
            Club.academic_year_id, ClubMembership.role, ClubMembership.status,
            ClubMembership.start_date, ClubMembership.end_date,
        )
        .join(Club, Club.id == ClubMembership.club_id)
        .where(
            Club.school_id == viewer.school_id, *_own_membership(viewer, role),
            ClubMembership.status.in_((MembershipStatus.ACTIVE, MembershipStatus.ENDED)),
        )
    )
    memberships = _page(db, membership_query, ClubMembership.id, DashboardMembership, query.limit, query.memberships_after)
    publication_scope = None
    if viewer.account_type == AccountType.TEACHER:
        pending = aliased(ActivityRevision)
        own_pending = select(pending.id).where(
            pending.activity_id == Activity.id, pending.status == ActivityRevisionStatus.PENDING,
        ).correlate(Activity).exists()
        teaches_club = select(ClubMembership.id).where(
            *_own_membership(viewer, role), ClubMembership.status == MembershipStatus.ACTIVE,
        ).correlate(Club).exists()
        publication_scope = ~(own_pending & teaches_club)
    publications = [PublishedActivity.model_validate(row) for row in list_published_activities(
        db, viewer, query.limit, activity_scope=publication_scope,
    )]
    revisions = _club_revisions(viewer, role, *REVISION_FIELDS).where(AcademicYear.status == AcademicYearStatus.ACTIVE)

    if viewer.account_type == AccountType.STUDENT:
        return StudentDashboard(
            memberships=memberships,
            published_activities=publications,
            representative_applications=list_student_representative_applications(
                db, viewer, limit=query.limit, after=query.applications_after,
            ),
            activity_revisions=_page(
                db, revisions.where(ActivityRevision.id == visible_revision_id(true(), true(), include_unpublished_history=True)),
                Activity.id, DashboardRevision, query.limit, query.activities_after,
            ),
        )

    invitations = list_teacher_invitations(db, viewer, limit=query.limit + 1, after=query.invitations_after)
    history = _club_revisions(viewer, role, *REVIEW_FIELDS).join(
        ActivityReview, ActivityReview.revision_id == ActivityRevision.id,
    ).where(or_(ActivityReview.actor_account_id == viewer.id, ActivityReview.represented_account_id == viewer.id))
    return TeacherDashboard(
        memberships=memberships,
        published_activities=publications,
        teacher_invitations=DashboardPage[PendingTeacherInvitation](
            items=[PendingTeacherInvitation.model_validate(row) for row in invitations[:query.limit]],
            next_cursor=invitations[query.limit - 1]["membership_id"] if len(invitations) > query.limit else None,
        ),
        pending_reviews=_page(
            db, revisions.where(ActivityRevision.status == ActivityRevisionStatus.PENDING,
                                ActivityRevision.id == visible_revision_id(true(), false())),
            Activity.id, DashboardRevision, query.limit, query.activities_after,
        ),
        review_history=_page(db, history, ActivityReview.id, ActivityReviewHistoryEntry, query.limit, query.history_after),
    )


def _correction_source():
    prior = aliased(ActivityRevision)
    return select(prior.id).where(
        prior.activity_id == ActivityRevision.activity_id,
        prior.revision_number == ActivityRevision.revision_number - 1,
        prior.status == ActivityRevisionStatus.CHANGES_REQUESTED,
    ).correlate(ActivityRevision)


def get_teacher_work(
    db: Session, viewer: Account, pending_after: UUID | None, history_after: TeacherHistoryCursor | None,
) -> TeacherWork:
    if viewer.account_type != AccountType.TEACHER:
        raise ActivityError(403, "Permission denied.")
    role = _viewer_role(viewer)
    scopes = (
        AcademicYear.status == AcademicYearStatus.ACTIVE,
        ~expired_completion_window(AcademicYear.id),
        select(School.id).where(School.id == viewer.school_id, School.is_active).exists(),
        ActivityRevision.status == ActivityRevisionStatus.PENDING,
        ActivityRevision.id == visible_revision_id(true(), false()),
    )
    pending = _club_revisions(viewer, role, *REVISION_FIELDS,
                              current_publication_id().label("current_publication_id"),
                              _correction_source().exists().label("is_resubmission")).where(*scopes)
    count = db.scalar(_club_revisions(viewer, role, func.count()).where(*scopes))

    # Decisions remain attributable to their actor after a membership ends.
    # Revision content still requires the same current access as revision details.
    can_view = (Club.status == ClubStatus.ACTIVE) & select(ClubMembership.id).where(
        *_own_membership(viewer, role), ClubMembership.status == MembershipStatus.ACTIVE,
    ).correlate(Club).exists()
    history = (
        select(*REVIEW_FIELDS, Club.name.label("club_name"), Club.icon_key, Club.colour_key,
               can_view.label("can_view_revision"), case((can_view, ActivityRevision.title)).label("title"))
        .select_from(ActivityReview)
        .join(ActivityRevision, ActivityRevision.id == ActivityReview.revision_id)
        .join(Activity, Activity.id == ActivityRevision.activity_id)
        .join(Club, Club.id == Activity.club_id)
        .where(Club.school_id == viewer.school_id, or_(
            ActivityReview.actor_account_id == viewer.id, ActivityReview.represented_account_id == viewer.id,
        ))
    )
    # Automatic deadline rejections have their own record and no teacher actor.
    if history_after is not None:
        history = history.where(tuple_(ActivityReview.reviewed_at, ActivityReview.id) < tuple_(
            history_after.reviewed_at, history_after.review_id,
        ))
    rows = db.execute(history.order_by(ActivityReview.reviewed_at.desc(), ActivityReview.id.desc()).limit(11)).mappings().all()
    return TeacherWork(
        pending_count=count, pending=_page(db, pending, Activity.id, TeacherPendingRevision, 10, pending_after),
        history=TeacherHistoryPage(
            items=[TeacherHistoryEntry.model_validate(row) for row in rows[:10]],
            next_cursor=TeacherHistoryCursor.model_validate(rows[9]) if len(rows) > 10 else None,
        ),
    )


def get_dashboard_club(db: Session, viewer: Account, club_id: UUID) -> DashboardClub:
    role = _viewer_role(viewer)
    membership = select(ClubMembership.id).where(*_own_membership(viewer, role))
    active_membership = membership.where(ClubMembership.status == MembershipStatus.ACTIVE).exists()

    if viewer.account_type == AccountType.STUDENT:
        own_application = select(RepresentativeApplication.id).where(
            RepresentativeApplication.club_id == Club.id,
            RepresentativeApplication.school_id == Club.school_id,
            RepresentativeApplication.applicant_account_id == viewer.id,
        ).exists()
        related = or_(active_membership, own_application, Club.created_by == viewer.id)
    else:
        own_invitation = membership.where(ClubMembership.status == MembershipStatus.PENDING).exists()
        related = or_(active_membership, own_invitation & Club.status.not_in((ClubStatus.REJECTED, ClubStatus.ARCHIVED)))

    row = db.execute(select(
        Club.id.label("club_id"), Club.academic_year_id, Club.name, Club.category, Club.description, Club.status, Club.icon_key, Club.colour_key,
    ).where(Club.id == club_id, Club.school_id == viewer.school_id, related)).mappings().one_or_none()
    if row is None:
        raise ActivityError(404, "Club not found.")
    return DashboardClub.model_validate(row)


def authorized_dashboard_revision(
    db: Session, viewer: Account, club_id: UUID, activity_id: UUID, revision_id: UUID,
):
    role = _viewer_role(viewer)
    scope = _club_revisions(viewer, role, *REVISION_FIELDS, ActivityRevision.description, ActivityRevision.edit_version).where(
        Club.id == club_id, Activity.id == activity_id, ActivityRevision.id == revision_id,
    )
    if viewer.account_type == AccountType.TEACHER:
        scope = scope.where(ActivityRevision.status != ActivityRevisionStatus.DRAFT)
    else:
        scope = scope.where(ActivityRevision.superseded_at.is_(None), or_(
            ActivityRevision.status != ActivityRevisionStatus.DRAFT, AcademicYear.status == AcademicYearStatus.ACTIVE,
        ))
    row = db.execute(scope.with_for_update(read=True, of=ActivityRevision)).mappings().one_or_none()
    if row is None:
        raise ActivityError(404, "Revision not found.")
    return row


def get_dashboard_revision(
    db: Session, viewer: Account, club_id: UUID, activity_id: UUID, revision_id: UUID, query: RevisionDetailQuery,
) -> DashboardRevisionDetail:
    revision = authorized_dashboard_revision(db, viewer, club_id, activity_id, revision_id)
    attachments = _page(
        db, select(
            ActivityAttachment.id, ActivityAttachment.revision_id, ActivityAttachment.file_name, ActivityAttachment.file_type,
        ).where(ActivityAttachment.revision_id == revision_id, ActivityAttachment.scan_passed_at.is_not(None)),
        ActivityAttachment.id, ActivityAttachmentResponse, query.limit, query.attachments_after,
    )
    reviews = _page(
        db, select(*REVIEW_FIELDS)
        .select_from(ActivityReview)
        .join(ActivityRevision, ActivityRevision.id == ActivityReview.revision_id)
        .join(Activity, Activity.id == ActivityRevision.activity_id)
        .where(ActivityReview.revision_id == revision_id),
        ActivityReview.id, ActivityReviewHistoryEntry, query.limit, query.reviews_after,
    )
    correction_draft_id = None
    if viewer.account_type == AccountType.STUDENT and revision.status == ActivityRevisionStatus.CHANGES_REQUESTED:
        correction_draft_id = db.scalar(select(ActivityRevision.id).join(
            Activity, Activity.id == ActivityRevision.activity_id,
        ).join(Club, Club.id == Activity.club_id).join(
            AcademicYear, AcademicYear.id == Club.academic_year_id,
        ).where(
            ActivityRevision.activity_id == activity_id,
            ActivityRevision.revision_number == revision.revision_number + 1,
            ActivityRevision.status == ActivityRevisionStatus.DRAFT,
            AcademicYear.status == AcademicYearStatus.ACTIVE,
        ))
    teacher_context = {}
    if viewer.account_type == AccountType.TEACHER and revision.status == ActivityRevisionStatus.PENDING:
        source = _correction_source().correlate(ActivityRevision)
        context = db.execute(select(
            current_publication_id().label("current_publication_id"),
            source.exists().label("is_resubmission"),
            select(ActivityReview.comments).where(ActivityReview.revision_id == source.scalar_subquery())
            .correlate(ActivityRevision).order_by(ActivityReview.reviewed_at.desc(), ActivityReview.id.desc())
            .limit(1).scalar_subquery().label("previous_feedback"),
            select(Account.full_name).join(ClubMembership, ClubMembership.account_id == Account.id).where(
                ClubMembership.club_id == Activity.club_id, ClubMembership.role == ClubRole.STUDENT_REP,
                ClubMembership.status == MembershipStatus.ACTIVE, Account.school_id == viewer.school_id,
                Account.account_type == AccountType.STUDENT, Account.is_active,
            ).correlate(Activity).scalar_subquery().label("student_representative"),
        ).select_from(ActivityRevision).join(Activity).where(ActivityRevision.id == revision_id)).mappings().one()
        teacher_context = dict(context)
    return DashboardRevisionDetail(**revision, **teacher_context, attachments=attachments, reviews=reviews,
                                   correction_draft_id=correction_draft_id)

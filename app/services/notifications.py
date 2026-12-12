"""Project a recipient's inbox from authorized workflow records. Only read receipts are new data."""
from datetime import datetime

from sqlalchemy import String, Uuid, and_, cast, func, literal, or_, select, tuple_, union_all
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import (
    AcademicYear, AcademicYearClosureRequest as Window, Account, Activity, ActivityDeadlineRejection,
    ActivityReview, ActivityRevision as Revision, AuditLog, Club, ClubMembership as Membership,
    ClubReview, TeacherAssistance, NotificationRead, RepresentativeApplication as Application,
)
from app.models.enums import AcademicYearStatus, AccountType, ClubRole, ClubStatus, MembershipStatus
from app.services.academic_year_write_guard import expired_completion_window
from app.services.activity_drafts import ActivityError
from app.services.activity_publications import publication_school
from app.services.closure_alerts import eligible_active_teacher_exists, pending_review_alert_query


def _event(kind, source, moment, href, year=Club.academic_year_id, *, decision="", deadline=None, audit=None, priority=1):
    return select(
        func.concat(kind, ".", source).label("event_key"), literal(kind).label("kind"),
        moment.label("occurred_at"), func.concat(href, "").label("href"), literal(priority).label("priority"),
        cast(decision, String).label("decision"), year.label("year_id"), cast(audit, Uuid).label("audit_id"),
        cast(deadline, Window.completion_deadline_at.type).label("deadline"),
    )


def _revision_source(query):
    return query.select_from(Revision).join(Activity, Activity.id == Revision.activity_id).join(Club, Club.id == Activity.club_id)


def _revision_link():
    return func.concat("/app/revision?club=", Club.id, "&activity=", Activity.id, "&revision=", Revision.id)


def _membership(viewer, role):
    return select(Membership.id).where(Membership.club_id == Club.id, Membership.role == role,
                                       Membership.account_id == viewer.id, Membership.status == MembershipStatus.ACTIVE).exists()


def _window(query, school):
    return query.select_from(Window).join(AcademicYear, AcademicYear.id == Window.academic_year_id).where(
        Window.school_id == school, Window.status == "PENDING", AcademicYear.status == AcademicYearStatus.ACTIVE,
        Window.requested_at <= func.statement_timestamp())


def _membership_audit(query, school):
    return query.select_from(AuditLog).join(Membership, cast(Membership.id, String) == AuditLog.entity_id).join(
        Club, Club.id == Membership.club_id).where(Club.school_id == school, AuditLog.entity_type == "club_membership",
                                                    Membership.role == ClubRole.TEACHER_REP)


def _student(viewer, school):
    yield _event("teacher_assistance_outcome", TeacherAssistance.id, TeacherAssistance.resolved_at,
                 func.concat("/app/club?club=", Club.id), decision=TeacherAssistance.status
                 ).select_from(TeacherAssistance).join(Club, Club.id == TeacherAssistance.club_id).where(
                     Club.school_id == school, TeacherAssistance.requested_by == viewer.id,
                     TeacherAssistance.resolved_at.is_not(None))

    representative = _membership(viewer, ClubRole.STUDENT_REP)
    selected = select(Application.id).where(Application.club_id == Club.id, Application.school_id == school,
                       Application.generation == Club.representative_generation,
                       Application.applicant_account_id == viewer.id, Application.status == "SELECTED").exists()
    own_club = or_(Club.created_by == viewer.id, selected)
    club_link = func.concat("/app/club?club=", Club.id)
    yield _event("club_decision", ClubReview.id, ClubReview.reviewed_at, club_link, decision=ClubReview.decision
                 ).select_from(ClubReview).join(Club, Club.id == ClubReview.club_id).where(Club.school_id == school, own_club)
    yield _event("application_decision", Application.id, Application.reviewed_at,
                 func.concat("/app/applications?application=", Application.id), decision=Application.status
                 ).select_from(Application).join(Club, Club.id == Application.club_id).where(
                     Application.school_id == school, Application.applicant_account_id == viewer.id, Application.reviewed_at.is_not(None))
    yield _membership_audit(_event("invitation_response", AuditLog.id, AuditLog.occurred_at, club_link,
                                   decision=AuditLog.action, audit=AuditLog.id), school).where(
        own_club, AuditLog.actor_account_id == Membership.account_id,
        AuditLog.action.in_(("TEACHER_INVITATION_ACCEPTED", "TEACHER_INVITATION_DECLINED")))
    visible = (Club.school_id == school, Club.status == ClubStatus.ACTIVE, representative, Revision.superseded_at.is_(None))
    yield _revision_source(_event("activity_decision", ActivityReview.id, ActivityReview.reviewed_at, _revision_link(),
                                  decision=ActivityReview.decision)).join(ActivityReview, ActivityReview.revision_id == Revision.id).where(*visible)
    yield _revision_source(_event("deadline_rejection", Revision.id, ActivityDeadlineRejection.resolved_at, _revision_link())
                           ).join(ActivityDeadlineRejection, ActivityDeadlineRejection.revision_id == Revision.id).where(*visible)
    related_club = select(Club.id).where(Club.school_id == school, Club.academic_year_id == Window.academic_year_id,
                                         or_(representative, and_(Club.status.in_(("PENDING", "CHANGES_REQUESTED")), own_club))).exists()
    yield _window(_event("closure_deadline", Window.id, Window.requested_at, "/app/clubs", Window.academic_year_id,
                         deadline=Window.completion_deadline_at, priority=0), school).where(related_club)


def _teacher(viewer, school):
    yield _event("teacher_invitation", Membership.id, Membership.created_at, "/app/clubs?view=invitations", priority=0
                 ).select_from(Membership).join(Club, Club.id == Membership.club_id).join(AcademicYear, AcademicYear.id == Club.academic_year_id).where(
        Club.school_id == school, Membership.account_id == viewer.id, Membership.role == ClubRole.TEACHER_REP,
        Membership.status == MembershipStatus.PENDING, AcademicYear.status == AcademicYearStatus.ACTIVE,
        ~expired_completion_window(AcademicYear.id),
        Club.status.not_in((ClubStatus.REJECTED, ClubStatus.ARCHIVED)))
    yield _membership_audit(_event("membership_change", AuditLog.id, AuditLog.occurred_at, "/app/clubs",
                                   decision=AuditLog.action, audit=AuditLog.id), school).where(
        Membership.account_id == viewer.id, AuditLog.action == "REPRESENTATIVE_ENDED")
    # A completion-window reminder replaces the ordinary task while the window is open.
    window_exists = select(Window.id).where(Window.academic_year_id == Club.academic_year_id, Window.status == "PENDING").exists()
    yield _revision_source(_event("awaiting_review", Revision.id, func.coalesce(Revision.submitted_at, Revision.created_at),
                                  _revision_link(), priority=0)).join(AcademicYear, AcademicYear.id == Club.academic_year_id).where(
        Club.school_id == school, AcademicYear.status == AcademicYearStatus.ACTIVE, Club.status == ClubStatus.ACTIVE,
        Revision.status == "PENDING", _membership(viewer, ClubRole.TEACHER_REP), ~window_exists)
    yield _pending_alert(viewer, school)


def _pending_alert(viewer, school):
    teacher = viewer.account_type == AccountType.TEACHER
    alert = pending_review_alert_query(
        school, viewer, attention_only=not teacher, include_outside_window=not teacher,
    ).add_columns(Club.academic_year_id).subquery()
    href = (func.concat("/app/revision?club=", alert.c.club_id, "&activity=", alert.c.activity_id, "&revision=", alert.c.revision_id)
            if teacher else func.concat("/app/years?year=", alert.c.academic_year_id))
    return _event("review_reminder" if teacher else "unresolved_review", alert.c.revision_id, alert.c.created_at,
                  href, alert.c.academic_year_id, deadline=alert.c.completion_deadline_at, priority=0)


def _admin(viewer, school):
    yield _event("representative_vacancy", AuditLog.id, AuditLog.occurred_at,
                 func.concat("/app/club?club=", Club.id), audit=AuditLog.id, priority=0
                 ).select_from(AuditLog).join(Membership, cast(Membership.id, String) == AuditLog.entity_id
                 ).join(Club, Club.id == Membership.club_id).where(Club.school_id == school,
                    AuditLog.action == "ACCOUNT_REPRESENTATIVE_ENDED")

    yield _event("teacher_assistance", TeacherAssistance.id, TeacherAssistance.requested_at,
                 "/app/teacher-assistance", priority=0).select_from(TeacherAssistance).join(
                     Club, Club.id == TeacherAssistance.club_id).join(AcademicYear, AcademicYear.id == Club.academic_year_id).where(
                         Club.school_id == school, AcademicYear.status == "ACTIVE", TeacherAssistance.status == "PENDING")

    year_link = func.concat("/app/years?year=", Window.academic_year_id)
    # Each resubmission updates the club and starts a new review task.
    ready_for_activation = select(Application.id).where(
        Application.club_id == Club.id, Application.school_id == school, Application.status == "SELECTED",
        Application.generation == Club.representative_generation,
    ).exists() & eligible_active_teacher_exists()
    submission = func.concat(Club.id, ".", func.extract("epoch", Club.updated_at))
    yield _event("club_request", submission, Club.updated_at, func.concat("/app/clubs?club=", Club.id), priority=0
                 ).select_from(Club).join(AcademicYear, AcademicYear.id == Club.academic_year_id).where(
        Club.school_id == school, Club.status == "PENDING", AcademicYear.status == AcademicYearStatus.ACTIVE,
        or_(Club.rolled_over_from_club_id.is_(None), ready_for_activation), ~expired_completion_window(AcademicYear.id))
    yield _event("application_pending", Application.id, Application.submitted_at,
                 func.concat("/app/applications?club=", Club.id), priority=0
                 ).select_from(Application).join(Club, Club.id == Application.club_id).join(AcademicYear, AcademicYear.id == Club.academic_year_id
                 ).where(Application.school_id == school, Application.status == "PENDING", AcademicYear.status == "ACTIVE",
                         Application.generation == Club.representative_generation,
                         ~expired_completion_window(AcademicYear.id))
    for kind, expired in (("closure_request", False), ("window_expired", True)):
        moment = Window.completion_deadline_at if expired else Window.requested_at
        yield _window(_event(kind, Window.id, moment, year_link, Window.academic_year_id,
                             priority=0, deadline=Window.completion_deadline_at), school).where(
            (Window.completion_deadline_at <= func.statement_timestamp()) == expired)
    yield _pending_alert(viewer, school)


def _events(db, viewer):
    school = publication_school(db, viewer)
    sources = {AccountType.SCHOOL_ADMIN: _admin, AccountType.TEACHER: _teacher, AccountType.STUDENT: _student}
    return union_all(*sources[viewer.account_type](viewer, school)).subquery()


def _with_reads(source, viewer):
    return source.outerjoin(NotificationRead, and_(NotificationRead.account_id == viewer.id,
                                                  NotificationRead.event_key == source.c.event_key))


def unread_count(db, viewer):
    source = _events(db, viewer)
    return db.scalar(select(func.count()).select_from(_with_reads(source, viewer)).where(NotificationRead.read_at.is_(None)))


def inbox(db, viewer, after, limit):
    source = _events(db, viewer)
    c = source.c
    query = select(c.event_key, c.kind, c.occurred_at, c.href, c.priority, c.decision, c.deadline, NotificationRead.read_at
                   ).select_from(_with_reads(source, viewer)).where(NotificationRead.read_at.is_(None))
    if after is not None:
        try:
            tier, stamp, key = after.split("/", 2)
            moment = datetime.fromisoformat(stamp)
            if tier not in ("0", "1") or moment.tzinfo is None or not key or "\x00" in key or len(key) > 120:
                raise ValueError
        except ValueError as exc:
            raise ActivityError(422, "Invalid notification cursor.") from exc
        query = query.where(or_(c.priority > int(tier), and_(c.priority == int(tier), tuple_(c.occurred_at, c.event_key) < (moment, key))))
    rows = db.execute(query.order_by(c.priority, c.occurred_at.desc(), c.event_key.desc()).limit(limit + 1)).mappings().all()
    cursor = None
    if len(rows) > limit:
        last = rows[limit - 1]
        cursor = f"{last.priority}/{last.occurred_at.isoformat()}/{last.event_key}"
    return {"items": [dict(row) for row in rows[:limit]], "next_cursor": cursor}


def mark_read(db: Session, viewer: Account, key: str | None, destination: str | None = None):
    source = _events(db, viewer)
    c = source.c
    selected = select(literal(viewer.id), c.event_key, c.year_id, c.audit_id)
    matching = c.event_key == key
    if destination is not None:
        matching = and_(matching, c.href == destination)
    if key is not None:
        selected = selected.where(matching)
    # A single statement fixes the set visible at click time. Stable lock order permits concurrent retries.
    write = insert(NotificationRead).from_select(
        ["account_id", "event_key", "academic_year_id", "audit_id"], selected.order_by(c.event_key),
    ).on_conflict_do_nothing()
    if key is None:
        db.execute(write)
    else:
        inserted = db.scalar(write.returning(NotificationRead.event_key))
        if inserted is None and not db.scalar(select(c.event_key).where(matching)):
            raise ActivityError(404, "Notification unavailable.")
    remaining = unread_count(db, viewer)
    db.commit()
    return remaining

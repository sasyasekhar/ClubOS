"""School-scoped counts and public club discovery for directly authenticated members."""
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import and_, case, func, select, tuple_

from app.models import Account, AcademicYear, Activity, ActivityReview, ActivityRevision, Club, ClubMembership, RepresentativeApplication, TeacherAssistance
from app.models.enums import AccountType, AcademicYearStatus, ClubRole, ClubStatus, MembershipStatus
from app.services.academic_year_write_guard import expired_completion_window
from app.services.activity_drafts import ActivityError


def current_student_membership():
    return select(ClubMembership.id).where(
        ClubMembership.club_id == Club.id, ClubMembership.role == ClubRole.STUDENT_REP,
        ClubMembership.status.in_((MembershipStatus.ACTIVE, MembershipStatus.PENDING)),
    ).exists()


def summary(db, viewer):
    year = db.scalar(select(AcademicYear).where(
        AcademicYear.school_id == viewer.school_id, AcademicYear.status == AcademicYearStatus.ACTIVE))
    scope = (Club.school_id == viewer.school_id, Club.academic_year_id == (year.id if year else None))
    active = (*scope, Club.status == ClubStatus.ACTIVE)
    own = select(ClubMembership.id).where(
        ClubMembership.club_id == Club.id, ClubMembership.account_id == viewer.id,
        ClubMembership.status == MembershipStatus.ACTIVE,
    ).exists()
    count = lambda query: db.scalar(query) or 0
    clubs = count(select(func.count()).select_from(Club).where(*active))
    represented = count(select(func.count()).select_from(Club).where(*active, own))
    public = select(func.count()).select_from(ActivityRevision).join(Activity).join(Club).where(
        *active, ActivityRevision.is_published, ActivityRevision.content_purged_at.is_(None))
    vacancies = count(select(func.count()).select_from(Club).where(*active, ~current_student_membership()))
    pending = select(func.count()).select_from(ActivityRevision).join(Activity).join(Club).where(
        *active, ActivityRevision.status == "PENDING")
    totals = {"active_clubs": clubs, "represented_clubs": represented, "published": count(public),
              "vacancies": vacancies, "pending_reviews": count(pending if viewer.account_type == AccountType.SCHOOL_ADMIN else pending.where(own))}
    if viewer.account_type == AccountType.SCHOOL_ADMIN:
        for role, name in ((AccountType.STUDENT, "students"), (AccountType.TEACHER, "teachers")):
            totals[name] = count(select(func.count()).select_from(Account).where(
                Account.school_id == viewer.school_id, Account.account_type == role, Account.is_active))
        totals["club_requests"] = count(select(func.count()).select_from(Club).where(*scope, Club.status == ClubStatus.PENDING))
        totals["teacher_assistance"] = count(select(func.count()).select_from(TeacherAssistance).join(Club).where(
            *scope, TeacherAssistance.status == "PENDING"))
        totals["applications"] = count(select(func.count()).select_from(RepresentativeApplication).join(Club).where(
            *scope, RepresentativeApplication.status == "PENDING",
            RepresentativeApplication.generation == Club.representative_generation))
    recent = []
    if viewer.account_type == AccountType.SCHOOL_ADMIN:
        from app.models import AuditLog
        events = db.execute(select(AuditLog.action, AuditLog.occurred_at).where(
            AuditLog.actor_account_id == viewer.id,
            AuditLog.action.in_(("CLUB_REVIEWED", "TEACHER_ASSISTANCE_REVIEWED", "REPRESENTATIVE_ENDED",
                "REPRESENTATIVE_REJOINED", "CLUB_REPRESENTATIVE_APPLICATION_REVIEWED", "ACADEMIC_YEAR_CLOSED"))
        ).order_by(AuditLog.occurred_at.desc(), AuditLog.id.desc()).limit(5)).mappings()
        recent = [dict(row) for row in events]
    from app.models import AcademicYearClosureRequest
    deadline = db.scalar(select(AcademicYearClosureRequest.completion_deadline_at).where(
        AcademicYearClosureRequest.school_id == viewer.school_id,
        AcademicYearClosureRequest.academic_year_id == year.id)) if year else None
    writable = year is not None and not db.scalar(select(expired_completion_window(year.id)))
    return {"totals": totals, "writable": writable, "deadline": deadline, "recent_admin_actions": recent}


def school_clubs(db, viewer, *, after, q, own_only, recent=False, limit=20):
    year = select(AcademicYear.id).where(
        AcademicYear.school_id == viewer.school_id, AcademicYear.status == AcademicYearStatus.ACTIVE).scalar_subquery()
    own = select(ClubMembership.id).where(
        ClubMembership.club_id == Club.id, ClubMembership.account_id == viewer.id,
        ClubMembership.status == MembershipStatus.ACTIVE).exists()
    # Unrelated members receive publication counts, never private activity counts.
    activities = select(func.count()).select_from(Activity).where(Activity.club_id == Club.id)
    publications = select(func.count()).select_from(ActivityRevision).join(Activity).where(
        Activity.club_id == Club.id, ActivityRevision.is_published, ActivityRevision.content_purged_at.is_(None))
    query = select(Club.id, Club.name, Club.category, Club.status, Club.icon_key, Club.colour_key,
                   case((own, activities.scalar_subquery()), else_=publications.scalar_subquery()).label("activity_count"),
                   own.label("represented"), (~current_student_membership()).label("vacant")).where(
        Club.school_id == viewer.school_id, Club.academic_year_id == year, Club.status == ClubStatus.ACTIVE,
        Club.name.icontains(q.strip(), autoescape=True))
    if own_only:
        query = query.where(own)
    try:
        if recent:
            latest = select(func.max(func.coalesce(
                ActivityReview.reviewed_at, ActivityRevision.submitted_at, Activity.created_at,
            ))).select_from(Activity).join(ActivityRevision).outerjoin(ActivityReview, and_(
                ActivityReview.revision_id == ActivityRevision.id, ActivityReview.decision == "APPROVED",
            )).where(
                Activity.club_id == Club.id, ActivityRevision.status == "APPROVED", ActivityRevision.is_published,
                ActivityRevision.superseded_at.is_(None), ActivityRevision.content_purged_at.is_(None),
                ActivityRevision.title.is_not(None), ActivityRevision.description.is_not(None),
                ActivityRevision.activity_date.is_not(None),
            ).scalar_subquery()
            published = func.coalesce(latest,datetime(1970,1,1,tzinfo=timezone.utc))
            if after:
                stamp, club_id = after.split("/")
                moment = datetime.fromisoformat(stamp)
                if moment.tzinfo is None:
                    raise ValueError
                query = query.where(tuple_(published,Club.id) < (moment,UUID(club_id)))
            query = query.add_columns(published.label("published_cursor")).order_by(published.desc(),Club.id.desc())
        else:
            if after:
                query = query.where(Club.id > UUID(str(after)))
            query = query.order_by(Club.id)
    except ValueError as exc:
        raise ActivityError(422,"Invalid club directory cursor.") from exc
    rows = db.execute(query.limit(limit + 1)).mappings().all()
    cursor = None
    if len(rows) > limit:
        last = rows[limit - 1]
        cursor = f"{last.published_cursor.isoformat()}/{last.id}" if recent else last.id
    items = [{key:value for key,value in row.items() if key != "published_cursor"} for row in rows[:limit]]
    return {"items":items,"next_cursor":cursor}

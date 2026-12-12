"""Small discovery reads for existing school-scoped workflows."""
from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, aliased

from app.config.database import get_db
from app.models.academic_year_closure_request import AcademicYearClosureRequest
from app.models.academic_year import AcademicYear
from app.models.account import Account
from app.models.club import Club
from app.models.club_membership import ClubMembership
from app.models.enums import AcademicYearStatus, AccountType, ClubRole, ClubStatus, MembershipStatus
from app.models.academic_year_final_export import AcademicYearFinalExport
from app.services.academic_year_write_guard import expired_completion_window
from app.services.representative_applications import _selected_applicant_query
from app.services.closure_alerts import eligible_active_teacher_exists
from app.schemas.dashboard import TeacherHistoryCursor, TeacherWork
from app.schemas.teacher_invitation import TeacherInvitationPage
from app.services.teacher_invitation import list_teacher_invitations
from app.services.dashboard import get_dashboard_club, get_teacher_work
from app.services.activity_drafts import ActivityError
from app.services.teacher_replacement import available_invitation_action
from app.models.school import School
from app.models.teacher_assistance import TeacherAssistance
from app.routes.auth import PRIVATE_HEADERS, require_auth_context
from app.security.permissions import require_roles
from app.services.academic_years import AcademicYearError, require_admin_school
from app.services.impersonation import ImpersonationError, current_impersonation
from app.services.sessions import AuthenticationContext, database_now

from app.services.workspace_approvals import APPROVAL_STATUSES, approvals
from app.services.workspace_clubs import club_details, club_drafts, recent_activities

router = APIRouter(prefix="/workspace", tags=["Workspace"])


@router.get("/context")
def workspace_context(response: Response, context: AuthenticationContext = Depends(require_auth_context),
                      db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    actor = context.actual_account
    if actor.account_type == AccountType.SCHOOL_ADMIN and context.authorized_school_id is None:
        raise HTTPException(403, "School administrator access is unavailable.", headers=PRIVATE_HEADERS)
    school = db.get(School, actor.school_id) if actor.school_id else None
    year = db.scalar(select(AcademicYear).where(AcademicYear.school_id == actor.school_id,
                                                AcademicYear.status == AcademicYearStatus.ACTIVE)) if school else None
    try:
        state = current_impersonation(db, context) if context.is_impersonating else None
    except ImpersonationError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc
    designated = bool(not state and school and actor.id == school.closure_teacher_account_id)
    requested = designated and year is not None and db.scalar(select(AcademicYearClosureRequest.id).where(
        AcademicYearClosureRequest.school_id == school.id, AcademicYearClosureRequest.academic_year_id == year.id
    ).limit(1)) is not None
    return {"name": actor.full_name, "role": actor.account_type, "school": school.name if school else None,
            "year": {"id": year.id, "name": year.name} if year else None, "impersonation": state,
            "server_time": database_now(db),
            "closure_teacher": designated, "closure_requested": requested}


@router.get("/club-requests")
def club_requests(response: Response, after: UUID | None = None, club_id: UUID | None = None, rollover_only: bool = False,
                  viewer: Account = Depends(require_roles(AccountType.SCHOOL_ADMIN, AccountType.STUDENT)),
                  db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    if viewer.account_type == AccountType.SCHOOL_ADMIN:
        try:
            school_id = require_admin_school(db, viewer)
        except AcademicYearError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc
    else:
        school_id = viewer.school_id
    query = select(Club.id, Club.name, Club.status, Club.description, Club.category, Club.icon_key, Club.colour_key).where(Club.school_id == school_id)
    if club_id:
        query = query.where(Club.id == club_id)
    if rollover_only:
        query = query.where(or_(Club.rolled_over_from_club_id.is_not(None), Club.status == ClubStatus.ACTIVE),
                            Club.academic_year_id.in_(select(AcademicYear.id).where(AcademicYear.status == AcademicYearStatus.ACTIVE)))
    if viewer.account_type == AccountType.SCHOOL_ADMIN:
        rollover = Club.rolled_over_from_club_id.is_not(None)
        selected = _selected_applicant_query(school_id, Club.id).correlate(Club).scalar_subquery()
        applicant = select(Account.id).where(Account.id == func.coalesce(Club.created_by, selected),
            Account.school_id == Club.school_id, Account.is_active, Account.account_type == AccountType.STUDENT).correlate(Club).exists()
        writable = (AcademicYear.status == AcademicYearStatus.ACTIVE) & ~expired_completion_window(AcademicYear.id)
        query = query.join(AcademicYear, AcademicYear.id == Club.academic_year_id).add_columns(
            rollover.label("rollover"), (writable & (Club.status == ClubStatus.PENDING)).label("awaiting_review"),
            (applicant & (~rollover | eligible_active_teacher_exists())).label("can_approve"))
    if viewer.account_type == AccountType.STUDENT:
        # A current or former representative already reaches the club through My memberships.
        listed_membership = select(ClubMembership.id).where(
            ClubMembership.club_id == Club.id, ClubMembership.account_id == viewer.id,
            ClubMembership.role == ClubRole.STUDENT_REP,
            ClubMembership.status.in_((MembershipStatus.ACTIVE, MembershipStatus.ENDED)),
        ).exists()
        query = query.where(Club.created_by == viewer.id, ~listed_membership)
    if after:
        query = query.where(Club.id > after)
    rows = db.execute(query.order_by(Club.id).limit(21)).mappings().all()
    return {"items": [dict(row) for row in rows[:20]], "next_cursor": rows[19].id if len(rows) > 20 else None}


@router.get("/teacher-options")
def teacher_options(response: Response, q: str = Query(default="", max_length=100), after: UUID | None = None,
                    teacher_id: UUID | None = None,
                    viewer: Account = Depends(require_roles(AccountType.STUDENT, AccountType.SCHOOL_ADMIN)),
                    db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    if viewer.account_type == AccountType.SCHOOL_ADMIN:
        try:
            require_admin_school(db, viewer)
        except AcademicYearError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc
    query = select(Account.id, Account.full_name).where(
        Account.school_id == viewer.school_id, Account.account_type == AccountType.TEACHER,
        Account.is_active.is_(True), Account.full_name.icontains(q.strip(), autoescape=True),
    )
    if after:
        query = query.where(Account.id > after)
    if teacher_id:
        query = query.where(Account.id == teacher_id)
    rows = db.execute(query.order_by(Account.id).limit(21)).mappings().all()
    return {"items": [dict(row) for row in rows[:20]], "next_cursor": rows[19].id if len(rows) > 20 else None}


@router.get("/clubs/{club_id}/student-actions")
def student_actions(club_id: UUID, response: Response, viewer: Account = Depends(require_roles(AccountType.STUDENT)),
                    db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    try:
        get_dashboard_club(db, viewer, club_id)
    except ActivityError as exc:
        raise HTTPException(exc.status_code, exc.detail) from exc
    club = db.get(Club, club_id)
    year = db.get(AcademicYear, club.academic_year_id)
    active = year.status == AcademicYearStatus.ACTIVE and not db.scalar(select(expired_completion_window(year.id)))
    representative = db.scalar(select(ClubMembership.id).where(
        ClubMembership.club_id == club.id, ClubMembership.account_id == viewer.id,
        ClubMembership.status == MembershipStatus.ACTIVE, ClubMembership.role == ClubRole.STUDENT_REP))
    return {"create_activity": bool(active and representative and club.status == ClubStatus.ACTIVE),
            "request_teacher": bool(active and club.status in (ClubStatus.ACTIVE, ClubStatus.PENDING)
                and (representative or (club.status == ClubStatus.PENDING and (
                    club.created_by == viewer.id or db.scalar(_selected_applicant_query(viewer.school_id, club.id)) == viewer.id)))
                and not db.scalar(select(ClubMembership.id).where(ClubMembership.club_id == club.id,
                    ClubMembership.role == ClubRole.TEACHER_REP,
                    ClubMembership.status.in_((MembershipStatus.PENDING, MembershipStatus.ACTIVE))))
                and not db.scalar(select(TeacherAssistance.id).where(TeacherAssistance.club_id == club.id,
                    TeacherAssistance.status.in_(("PENDING", "INVITED"))))),
            "resubmit": active and club.created_by == viewer.id and club.status == ClubStatus.CHANGES_REQUESTED,
            "invite": available_invitation_action(db, viewer, club) if active else None}


@router.get("/clubs/{club_id}/representatives")
def representatives(club_id: UUID, response: Response, after: UUID | None = None,
                    admin: Account = Depends(require_roles(AccountType.SCHOOL_ADMIN)), db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    try:
        school_id = require_admin_school(db, admin)
    except AcademicYearError as exc:
        raise HTTPException(exc.status_code, exc.detail) from exc
    club = db.scalar(select(Club).where(Club.id == club_id, Club.school_id == school_id))
    if club is None:
        raise HTTPException(404, "Club not found.")
    writable = club.status == ClubStatus.ACTIVE and db.scalar(select(AcademicYear.id).where(
        AcademicYear.id == club.academic_year_id, AcademicYear.status == AcademicYearStatus.ACTIVE,
        ~expired_completion_window(AcademicYear.id))) is not None
    current = aliased(ClubMembership)
    occupied = select(current.id).where(current.club_id == club_id, current.role == ClubMembership.role,
                                        current.status.in_((MembershipStatus.ACTIVE, MembershipStatus.PENDING))).exists()
    student = club.created_by or db.scalar(_selected_applicant_query(school_id, club.id))
    eligible = or_((ClubMembership.role == ClubRole.STUDENT_REP) & (Account.id == student) & (Account.account_type == AccountType.STUDENT),
                   (ClubMembership.role == ClubRole.TEACHER_REP) & (Account.account_type == AccountType.TEACHER))
    query = select(ClubMembership.id, Account.full_name, ClubMembership.role, ClubMembership.status,
                   ((ClubMembership.status == MembershipStatus.ACTIVE) & writable).label("can_end"),
                   ((ClubMembership.status == MembershipStatus.ENDED) & writable & Account.is_active & eligible & ~occupied).label("can_rejoin")
                   ).join(Account, Account.id == ClubMembership.account_id).where(
        ClubMembership.club_id == club_id, Account.school_id == school_id,
        ClubMembership.status.in_((MembershipStatus.ACTIVE, MembershipStatus.ENDED)))
    if after:
        query = query.where(ClubMembership.id > after)
    rows = db.execute(query.order_by(ClubMembership.id).limit(21)).mappings().all()
    return {"items": [dict(row) for row in rows[:20]], "next_cursor": rows[19].id if len(rows) > 20 else None}

@router.get("/years/{year_id}")
def year_details(year_id: UUID, response: Response, admin: Account = Depends(require_roles(AccountType.SCHOOL_ADMIN)),
                 db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    try:
        school = require_admin_school(db, admin)
    except AcademicYearError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc
    year = db.execute(select(AcademicYear.name, AcademicYear.start_date, AcademicYear.end_date, AcademicYear.status,
        select(AcademicYearFinalExport.export_id).where(AcademicYearFinalExport.academic_year_id == AcademicYear.id).exists().label("exported")
    ).where(AcademicYear.id == year_id, AcademicYear.school_id == school)).mappings().one_or_none()
    if year is None:
        raise HTTPException(404, "Academic year unavailable.", headers=PRIVATE_HEADERS)
    return dict(year)


@router.get("/summary")
def summary(response: Response, viewer: Account = Depends(require_roles(
        AccountType.STUDENT, AccountType.TEACHER, AccountType.SCHOOL_ADMIN)), db: Session = Depends(get_db)):
    from app.services.workspace_summary import summary as school_summary
    response.headers.update(PRIVATE_HEADERS)
    if viewer.account_type == AccountType.SCHOOL_ADMIN:
        try:
            require_admin_school(db, viewer)
        except AcademicYearError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc
    return school_summary(db, viewer)


@router.get("/school-clubs")
def school_clubs(response: Response, after: str | None = Query(default=None, max_length=110),
                 q: str = Query(default="", max_length=100), own_only: bool = False,
                 recent: bool = False, limit: int = Query(default=20, ge=1, le=50), viewer: Account = Depends(require_roles(
                     AccountType.STUDENT, AccountType.TEACHER, AccountType.SCHOOL_ADMIN)), db: Session = Depends(get_db)):
    from app.services.workspace_summary import school_clubs as discover
    response.headers.update(PRIVATE_HEADERS)
    if viewer.account_type == AccountType.SCHOOL_ADMIN:
        try:
            require_admin_school(db, viewer)
        except AcademicYearError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc
    try:
        return discover(db, viewer, after=after, q=q, own_only=own_only, recent=recent, limit=limit)
    except ActivityError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc


@router.get("/approvals/{tab}")
def approval_queue(tab: Literal["activities", "clubs", "positions"], response: Response,
                   status: str | None = None, after: UUID | None = None,
                   limit: int = Query(default=20, ge=1, le=50),
                   viewer: Account = Depends(require_roles(AccountType.STUDENT)), db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    if (status is not None and status not in APPROVAL_STATUSES[tab]) or (after is not None and status is None):
        raise HTTPException(422, "Invalid approval section.", headers=PRIVATE_HEADERS)
    try:
        return approvals(db, viewer, tab, status, after, limit)
    except ActivityError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc


@router.get("/club-activity")
def clubs_recent_activity(response: Response,
                          viewer: Account = Depends(require_roles(AccountType.STUDENT, AccountType.TEACHER)),
                          db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    try:
        return recent_activities(db, viewer)
    except ActivityError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc


@router.get("/clubs/{club_id}/details")
def workspace_club_details(club_id: UUID, response: Response, after: str | None = Query(default=None, max_length=150),
                           limit: int = Query(default=20, ge=1, le=50),
                           viewer: Account = Depends(require_roles(AccountType.STUDENT, AccountType.TEACHER, AccountType.SCHOOL_ADMIN)),
                           db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    try:
        return club_details(db, viewer, club_id, after, limit)
    except ActivityError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc


@router.get("/clubs/{club_id}/drafts")
def workspace_club_drafts(club_id: UUID, response: Response, after: str | None = Query(default=None, max_length=150),
                          limit: int = Query(default=20, ge=1, le=50),
                          viewer: Account = Depends(require_roles(AccountType.STUDENT)), db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    try:
        return club_drafts(db, viewer, club_id, after, limit)
    except ActivityError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc


def teacher_history_cursor(reviewed_at: datetime | None = None, review_id: UUID | None = None):
    if reviewed_at is None and review_id is None:
        return None
    if reviewed_at is None or reviewed_at.tzinfo is None or review_id is None:
        raise HTTPException(422, "Both history cursor fields are required.")
    return TeacherHistoryCursor(reviewed_at=reviewed_at, review_id=review_id)


@router.get("/teacher-activities")
def teacher_activities(
    response: Response, pending_after: UUID | None = None,
    history_after: TeacherHistoryCursor | None = Depends(teacher_history_cursor),
    viewer: Account = Depends(require_roles(AccountType.TEACHER)), db: Session = Depends(get_db),
) -> TeacherWork:
    response.headers.update(PRIVATE_HEADERS)
    try:
        return get_teacher_work(db, viewer, pending_after, history_after)
    except ActivityError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc


@router.get("/teacher-invitations")
def teacher_invitations(
    response: Response, after: UUID | None = None, limit: int = Query(default=10, ge=1, le=25),
    viewer: Account = Depends(require_roles(AccountType.TEACHER)), db: Session = Depends(get_db),
) -> TeacherInvitationPage:
    response.headers.update(PRIVATE_HEADERS)
    rows = list_teacher_invitations(db, viewer, after=after, limit=limit + 1, details=True)
    return TeacherInvitationPage(items=rows[:limit], next_cursor=rows[limit - 1]["membership_id"] if len(rows) > limit else None)

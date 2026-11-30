"""Small discovery reads for existing school-scoped workflows."""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config.database import get_db
from app.models.academic_year_closure_request import AcademicYearClosureRequest
from app.models.academic_year import AcademicYear
from app.models.account import Account
from app.models.club import Club
from app.models.club_membership import ClubMembership
from app.models.enums import AcademicYearStatus, AccountType, ClubRole, ClubStatus, MembershipStatus
from app.services.dashboard import get_dashboard_club
from app.services.activity_drafts import ActivityError
from app.services.teacher_replacement import available_invitation_action
from app.models.school import School
from app.routes.auth import PRIVATE_HEADERS, require_auth_context
from app.security.permissions import require_roles
from app.services.academic_years import AcademicYearError, require_admin_school
from app.services.impersonation import ImpersonationError, current_impersonation
from app.services.sessions import AuthenticationContext, database_now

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
def club_requests(response: Response, after: UUID | None = None,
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
    query = select(Club.id, Club.name, Club.status, Club.description, Club.category).where(Club.school_id == school_id)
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
def teacher_options(response: Response, q: str = Query(min_length=1, max_length=100), after: UUID | None = None,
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
    rows = db.execute(query.order_by(Account.id).limit(21)).mappings().all() if q.strip() else []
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
    active = year.status == AcademicYearStatus.ACTIVE
    representative = db.scalar(select(ClubMembership.id).where(
        ClubMembership.club_id == club.id, ClubMembership.account_id == viewer.id,
        ClubMembership.status == MembershipStatus.ACTIVE, ClubMembership.role == ClubRole.STUDENT_REP))
    return {"create_activity": bool(active and representative and club.status == ClubStatus.ACTIVE),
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
    if not db.scalar(select(Club.id).where(Club.id == club_id, Club.school_id == school_id)):
        raise HTTPException(404, "Club not found.")
    query = select(ClubMembership.id, Account.full_name, ClubMembership.role, ClubMembership.status).join(
        Account, Account.id == ClubMembership.account_id).where(
        ClubMembership.club_id == club_id, Account.school_id == school_id,
        ClubMembership.status.in_((MembershipStatus.ACTIVE, MembershipStatus.ENDED)))
    if after:
        query = query.where(ClubMembership.id > after)
    rows = db.execute(query.order_by(ClubMembership.id).limit(21)).mappings().all()
    return {"items": [dict(row) for row in rows[:20]], "next_cursor": rows[19].id if len(rows) > 20 else None}

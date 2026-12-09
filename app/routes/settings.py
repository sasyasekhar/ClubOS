"""Direct account settings. Deactivation retains historical records pending erasure policy."""
from uuid import UUID, NAMESPACE_URL, uuid5

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from typing import Annotated
from sqlalchemy import or_, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.config.database import get_db
from app.models import (
    Account, AccountDeletion, AcademicYear, AuditLog, AuthSession, Club, ClubMembership,
    ImpersonationSession, School, TeacherAssistance,
)
from app.models.enums import AccountType, AcademicYearStatus, ClubRole, MembershipStatus, ImpersonationStatus
from app.models.representative_application import RepresentativeApplication, RepresentativeApplicationStatus
from app.routes.auth import PRIVATE_HEADERS, require_auth_context
from app.security.password import hash_password, verify_password
from app.services.identity_images import retire_profile
from app.services.representative_memberships import close_membership
from app.services.sessions import AuthenticationContext, database_now, finish_impersonation

router = APIRouter(prefix="/account", tags=["Account settings"])


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    full_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=150)]


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=12, max_length=128)


class DeletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: str = Field(min_length=1, max_length=128)
    confirm: bool


def direct(context):
    if context.is_impersonating or context.impersonation_invalidated:
        raise HTTPException(403, "End impersonation before using account settings.")
    return context.actual_account


def lock_security_state(db, account):
    # NOWAIT avoids cycles with concurrent tabs, login renewal and represented sessions.
    db.scalars(select(AuthSession).where(AuthSession.account_id == account.id).order_by(AuthSession.id)
               .with_for_update(nowait=True)).all()
    return db.scalar(select(Account).where(Account.id == account.id)
                     .with_for_update(nowait=True).execution_options(populate_existing=True))


def verify_current(account, password):
    if not verify_password(password, account.password_hash):
        raise HTTPException(403, "The current password is incorrect.")


def revoke_all(db, account, reason):
    now = database_now(db)
    sessions = db.scalars(select(AuthSession).where(AuthSession.account_id == account.id)).all()
    represented = db.scalars(select(ImpersonationSession).where(
        or_(ImpersonationSession.admin_account_id == account.id, ImpersonationSession.target_account_id == account.id),
        ImpersonationSession.status == ImpersonationStatus.ACTIVE).order_by(ImpersonationSession.id)
        .with_for_update(nowait=True)).all()
    for state in represented:
        finish_impersonation(db, state, status=ImpersonationStatus.ENDED, reason=reason, ended_at=now)
    for session in sessions:
        if session.revoked_at is None:
            session.revoked_at = now


@router.get("/settings")
def settings(response: Response, context: AuthenticationContext = Depends(require_auth_context)):
    account = direct(context)
    response.headers.update(PRIVATE_HEADERS)
    return {"full_name": account.full_name, "username": account.username, "email": account.email,
            "role": account.account_type, "can_deactivate": account.account_type in (AccountType.STUDENT, AccountType.TEACHER)}


@router.patch("/profile", status_code=204)
def profile(payload: ProfileUpdate, context: AuthenticationContext = Depends(require_auth_context),
            db: Session = Depends(get_db)):
    account = direct(context)
    account.full_name = payload.full_name
    db.add(AuditLog(actor_account_id=account.id, action="PROFILE_UPDATED", entity_type="account", entity_id=str(account.id)))
    db.commit()


@router.post("/password", status_code=204)
def password(payload: PasswordChange, context: AuthenticationContext = Depends(require_auth_context),
             db: Session = Depends(get_db)):
    try:
        account = lock_security_state(db, direct(context))
        verify_current(account, payload.current_password)
        account.password_hash = hash_password(payload.new_password)
        revoke_all(db, account, "PASSWORD_CHANGED")
        db.add(AuditLog(actor_account_id=account.id, action="PASSWORD_CHANGED", entity_type="account", entity_id=str(account.id)))
        db.commit()
    except OperationalError as exc:
        db.rollback()
        raise HTTPException(409, "Another account operation is running. Try again.") from exc


@router.post("/deletion", status_code=200)
def deactivate(payload: DeletionRequest, idempotency_key: UUID = Header(alias="Idempotency-Key"),
               context: AuthenticationContext = Depends(require_auth_context), db: Session = Depends(get_db)):
    try:
        account = lock_security_state(db, direct(context))
        verify_current(account, payload.password)
        if not payload.confirm:
            raise HTTPException(422, "Confirm that you want to deactivate your account.")
        if account.account_type in (AccountType.SCHOOL_ADMIN, AccountType.PLATFORM_OWNER):
            raise HTTPException(409, "Administrative succession must be completed before this account can be deactivated.")
        request = db.scalar(select(AccountDeletion).where(AccountDeletion.account_id == account.id))
        if request:
            return {"status": request.status}
        now = database_now(db)
        # Year and club lock order matches ordinary representative mutations. Closed history stays intact.
        years = db.scalars(select(AcademicYear).where(AcademicYear.school_id == account.school_id,
            AcademicYear.status == AcademicYearStatus.ACTIVE).order_by(AcademicYear.id).with_for_update()).all()
        for year in years:
            clubs = db.scalars(select(Club).where(Club.school_id == account.school_id, Club.academic_year_id == year.id)
                               .order_by(Club.id).with_for_update()).all()
            for club in clubs:
                memberships = db.scalars(select(ClubMembership).where(
                    ClubMembership.club_id == club.id, ClubMembership.account_id == account.id,
                    ClubMembership.status.in_((MembershipStatus.ACTIVE, MembershipStatus.PENDING)))).all()
                selected = db.scalar(select(RepresentativeApplication.id).where(
                    RepresentativeApplication.club_id == club.id,
                    RepresentativeApplication.applicant_account_id == account.id,
                    RepresentativeApplication.generation == club.representative_generation,
                    RepresentativeApplication.status == RepresentativeApplicationStatus.SELECTED))
                if selected and not any(member.role == ClubRole.STUDENT_REP for member in memberships):
                    club.representative_generation += 1
                for membership in memberships:
                    if membership.role == ClubRole.TEACHER_REP:
                        assistance = db.scalar(select(TeacherAssistance).where(
                            TeacherAssistance.membership_id == membership.id, TeacherAssistance.status == "INVITED"))
                        if assistance:
                            assistance.status = "DECLINED"
                            assistance.resolved_at = now
                    close_membership(club, membership, now.date())
                    db.add(AuditLog(actor_account_id=account.id, action="ACCOUNT_REPRESENTATIVE_ENDED",
                        entity_type="club_membership", entity_id=str(membership.id), details={"club_id":str(club.id)},
                        occurred_at=now))
        school = db.get(School, account.school_id)
        if school and school.closure_teacher_account_id == account.id:
            school.closure_teacher_account_id = None
            school.closure_teacher_designation_id = None
        revoke_all(db, account, "ACCOUNT_DEACTIVATED")
        account.is_active = False
        retire_profile(db, account.id)
        request = AccountDeletion(id=uuid5(NAMESPACE_URL, f"clubos:deactivate:{account.id}:{idempotency_key}"),
            account_id=account.id, status="DEACTIVATED_ERASURE_PENDING", requested_at=now)
        db.add_all([request, AuditLog(actor_account_id=account.id, action="ACCOUNT_DEACTIVATED",
            entity_type="account", entity_id=str(account.id), occurred_at=now)])
        db.commit()
        return {"status": request.status}
    except OperationalError as exc:
        db.rollback()
        raise HTTPException(409, "Another account operation is running. Try again.") from exc

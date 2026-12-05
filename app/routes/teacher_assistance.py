from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config.database import get_db
from app.models import Account, AcademicYear, Club, TeacherAssistance
from app.models.enums import AccountType, AcademicYearStatus
from app.routes.auth import PRIVATE_HEADERS
from app.security.permissions import require_roles
from app.services.academic_years import AcademicYearError, require_admin_school
from app.services.club_registration import ClubRequestError
from app.services.teacher_assistance import request_assistance, resolve_assistance

router = APIRouter(tags=["Teacher assistance"])


class Assignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    teacher_account_id: UUID | None = None
    decline: bool = False

    @model_validator(mode="after")
    def choice(self):
        if self.decline == (self.teacher_account_id is not None):
            raise ValueError("Choose a teacher or decline the request.")
        return self


@router.get("/workspace/teacher-assistance")
def assistance_list(response: Response, after: UUID | None = None,
                    admin: Account = Depends(require_roles(AccountType.SCHOOL_ADMIN)), db: Session = Depends(get_db)):
    response.headers.update(PRIVATE_HEADERS)
    try:
        require_admin_school(db, admin)
    except AcademicYearError as exc:
        raise HTTPException(exc.status_code, exc.detail) from exc
    query = select(TeacherAssistance.id, TeacherAssistance.club_id, TeacherAssistance.status,
                   Club.name, TeacherAssistance.requested_at).join(Club, Club.id == TeacherAssistance.club_id).join(AcademicYear, AcademicYear.id == Club.academic_year_id).where(
        Club.school_id == admin.school_id, AcademicYear.status == AcademicYearStatus.ACTIVE)
    if after:
        query = query.where(TeacherAssistance.id > after)
    rows = db.execute(query.order_by(TeacherAssistance.id).limit(21)).mappings().all()
    return {"items": [dict(row) for row in rows[:20]], "next_cursor": rows[19].id if len(rows) > 20 else None}


@router.post("/clubs/{club_id}/teacher-assistance", status_code=201)
def ask_for_teacher(club_id: UUID, idempotency_key: UUID = Header(alias="Idempotency-Key"),
                    student: Account = Depends(require_roles(AccountType.STUDENT)), db: Session = Depends(get_db)):
    try:
        return request_assistance(db, student, club_id, idempotency_key)
    except ClubRequestError as exc:
        raise HTTPException(exc.status_code, exc.detail) from exc


@router.post("/clubs/{club_id}/teacher-assistance/{request_id}")
def assign_teacher(club_id: UUID, request_id: UUID, payload: Assignment,
                   idempotency_key: UUID = Header(alias="Idempotency-Key"),
                   admin: Account = Depends(require_roles(AccountType.SCHOOL_ADMIN)), db: Session = Depends(get_db)):
    try:
        return resolve_assistance(db, admin, club_id, request_id, payload.teacher_account_id, payload.decline, idempotency_key)
    except (ClubRequestError, AcademicYearError) as exc:
        raise HTTPException(exc.status_code, exc.detail) from exc

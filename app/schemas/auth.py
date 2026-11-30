
from pydantic import BaseModel, EmailStr, Field, ConfigDict
from uuid import UUID
from typing import Literal
from app.models.enums import AccountType


class TermsAcceptance(BaseModel):
    terms_accepted: bool
    school_terms_accepted: bool = False
    versions: dict[str, str]


class SchoolRegistration(BaseModel):
    acceptance: TermsAcceptance | None = None
    school_name: str = Field(min_length=2, max_length=200)
    admin_full_name: str = Field(min_length=2, max_length=150)
    username: str = Field(min_length=3, max_length=80)
    email: EmailStr
    password: str = Field(min_length=12, max_length=128)


class SchoolRegistrationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    school_id: UUID
    school_code: str
    admin_account_id: UUID

class MemberRegistration(BaseModel):
    acceptance: TermsAcceptance | None = None
    school_code: str = Field(min_length=4, max_length=30)
    full_name: str = Field(min_length=2, max_length=150)
    username: str = Field(min_length=3, max_length=80)
    email: EmailStr
    password: str = Field(min_length=12, max_length=128)
    account_type: Literal[
        AccountType.STUDENT,
        AccountType.TEACHER,
    ]


class MemberRegistrationResponse(BaseModel):
    account_id: UUID
    school_id: UUID
    account_type: AccountType


class LoginRequest(BaseModel):
    identifier: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=1, max_length=128)


class AccountResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    school_id: UUID | None
    username: str
    full_name: str
    account_type: AccountType


class LoginResponse(BaseModel):
    account: AccountResponse
    tab_key: str

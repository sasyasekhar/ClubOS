
from json import loads
from pathlib import Path
from uuid import UUID
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from app.models.enums import ClubReviewDecision, ClubStatus


ClubName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=2, max_length=150),
]

Category = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=2, max_length=100),
]


APPEARANCE_OPTIONS = loads((Path(__file__).parents[1] / "static/icons/club-appearance.json").read_text())


class ClubIdentity(BaseModel):
    icon_key: str = "users-round"
    colour_key: str = "forest"


class ClubAppearance(BaseModel):
    model_config = ConfigDict(extra="forbid")
    icon_key: str = Field(max_length=40)
    colour_key: str = Field(max_length=20)

    @field_validator("icon_key", "colour_key")
    @classmethod
    def allowed_key(cls, value, info):
        choices = APPEARANCE_OPTIONS["icons" if info.field_name == "icon_key" else "colours"]
        if value not in choices:
            raise ValueError("Choose an available club appearance option.")
        return value


class ClubRequest(BaseModel):
    name: ClubName
    description: str | None = Field(default=None, max_length=5000)
    category: Category
    teacher_account_id: UUID | None = None


    request_teacher: bool = False

    @model_validator(mode="after")
    def teacher_choice(self):
        if self.request_teacher == (self.teacher_account_id is not None):
            raise ValueError("Choose a teacher or request administrator assistance.")
        return self


class ClubEditableFields(ClubAppearance):
    name: ClubName
    description: str | None = Field(default=None, max_length=5000)


class ClubEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected: ClubEditableFields
    changes: ClubEditableFields


class ClubRegistrationRequest(ClubRequest):
    appearance: ClubAppearance | None = None


class ClubRegistrationResponse(BaseModel):
    id: UUID
    school_id: UUID
    academic_year_id: UUID
    status: ClubStatus
    teacher_account_id: UUID | None = None


class ClubReviewRequest(BaseModel):
    decision: ClubReviewDecision
    comments: str | None = Field(default=None, max_length=5000)

    @model_validator(mode="after")
    def validate_comments(self):
        self.comments = (
            self.comments.strip() if self.comments else None
        )

        if self.decision in (
            ClubReviewDecision.REJECTED,
            ClubReviewDecision.CHANGES_REQUESTED,
        ) and not self.comments:
            raise ValueError("Review comments are required.")

        return self


class ClubReviewResponse(BaseModel):
    id: UUID
    club_id: UUID
    decision: ClubReviewDecision
    club_status: ClubStatus

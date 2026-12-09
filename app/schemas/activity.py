
from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from typing import Annotated

from app.schemas.club import ClubIdentity
from app.models.enums import ActivityRevisionStatus

from pydantic import model_validator
from app.models.enums import ActivityReviewDecision



CleanTitle = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=2, max_length=200),
]

CleanCategory = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=2, max_length=100),
]


class ActivityDraftCreate(BaseModel):
    title: CleanTitle
    activity_date: date
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10000)]
    category: CleanCategory | None = None


class ActivityDraftResponse(BaseModel):
    edit_version: int = 0
    activity_id: UUID
    revision_id: UUID
    revision_number: int
    status: ActivityRevisionStatus


class ActivityAttachmentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    revision_id: UUID
    file_name: str
    file_type: str


class RestorePreviousVersionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_revision_id: UUID


class PreviousActivityVersion(BaseModel):
    activity_id: UUID
    current_revision_id: UUID
    revision_id: UUID
    revision_number: int
    title: str
    description: str
    category: str | None
    activity_date: date
    published_at: datetime | None
    superseded_at: datetime
    recovery_expires_at: datetime
    attachments: list[ActivityAttachmentResponse]
    unavailable_attachment_count: int


class ActivityReviewRequest(BaseModel):
    decision: ActivityReviewDecision
    comments: str | None = Field(default=None, max_length=5000)

    @model_validator(mode="after")
    def validate_comments(self):
        self.comments = self.comments.strip() if self.comments else None

        if self.decision in (
            ActivityReviewDecision.REJECTED,
            ActivityReviewDecision.CHANGES_REQUESTED,
        ) and not self.comments:
            raise ValueError("Review explanation is required.")

        return self


class ActivityReviewResponse(BaseModel):
    review_id: UUID
    revision_id: UUID
    decision: ActivityReviewDecision
    status: ActivityRevisionStatus


class PublishedActivity(ClubIdentity):
    activity_id: UUID
    revision_id: UUID
    revision_number: int
    club_id: UUID
    club_name: str
    title: str
    description: str
    category: str | None
    activity_date: date


class ActivityDraftContent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, max_length=200)
    activity_date: date | None = None
    description: str | None = Field(default=None, max_length=10000)
    category: str | None = Field(default=None, max_length=100)


class ActivityAutosave(ActivityDraftContent):
    expected_version: int = Field(ge=0)

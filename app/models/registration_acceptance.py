from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, ForeignKeyConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class RegistrationAcceptance(Base):
    __tablename__ = "registration_acceptances"
    __table_args__ = (
        ForeignKeyConstraint(["school_id", "account_id"], ["accounts.school_id", "accounts.id"],
                             name="fk_registration_acceptance_school_account"),
    )

    account_id: Mapped[UUID] = mapped_column(primary_key=True)
    school_id: Mapped[UUID]
    accepted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    terms: Mapped[dict] = mapped_column(JSONB)
    privacy_notice_presented: Mapped[dict] = mapped_column(JSONB)
    school_terms: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class TeacherAssistance(Base):
    __tablename__ = "teacher_assistance"
    __table_args__ = (
        CheckConstraint("status IN ('PENDING', 'INVITED', 'RESOLVED', 'DECLINED')", name="ck_teacher_assistance_status"),
        Index("uq_teacher_assistance_open", "club_id", unique=True,
              postgresql_where=text("status IN ('PENDING', 'INVITED')")),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    club_id: Mapped[UUID] = mapped_column(ForeignKey("clubs.id"), index=True)
    requested_by: Mapped[UUID] = mapped_column(ForeignKey("accounts.id"))
    status: Mapped[str] = mapped_column(String(16), default="PENDING")
    membership_id: Mapped[UUID | None] = mapped_column(ForeignKey("club_memberships.id"))
    requested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime, ForeignKey, Index, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class NotificationRead(Base):
    __tablename__ = "notification_reads"
    __table_args__ = (
        Index("ix_notification_reads_audit_id", "audit_id", postgresql_where=text("audit_id IS NOT NULL")),
        Index("ix_notification_reads_academic_year_id", "academic_year_id"),
    )

    account_id: Mapped[UUID] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    event_key: Mapped[str] = mapped_column(String(120), primary_key=True)
    academic_year_id: Mapped[UUID] = mapped_column(ForeignKey("academic_years.id", ondelete="CASCADE"))
    audit_id: Mapped[UUID | None] = mapped_column(ForeignKey("audit_logs.id", ondelete="CASCADE"))
    read_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, Index, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class IdentityImage(Base):
    __tablename__ = "identity_images"
    __table_args__ = (
        CheckConstraint("kind IN ('profile', 'club')", name="ck_identity_image_kind"),
        CheckConstraint("state IN ('staged', 'active', 'retired')", name="ck_identity_image_state"),
        CheckConstraint("state <> 'active' OR (scan_passed_at IS NOT NULL AND size_bytes IS NOT NULL "
                        "AND content_sha256 IS NOT NULL)", name="ck_identity_image_scan"),
        Index("uq_identity_image_active_owner", "kind", "owner_id", unique=True,
              postgresql_where=text("state = 'active'")),
        Index("ix_identity_image_cleanup", "state", "created_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    kind: Mapped[str] = mapped_column(String(10))
    # The cleanup entry survives removal of the associated account or club.
    owner_id: Mapped[UUID]
    state: Mapped[str] = mapped_column(String(10))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    scan_passed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    size_bytes: Mapped[int | None]
    content_sha256: Mapped[str | None] = mapped_column(String(64))

    @property
    def storage_key(self) -> str:
        return f"identity-images/{self.id}.png"

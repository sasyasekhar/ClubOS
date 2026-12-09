"""Track scanned private identity images and their cleanup lifecycle."""
import sqlalchemy as sa
from alembic import op

revision = "29a01f8b1006"
down_revision = "29a01f8b1005"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "identity_images",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("owner_id", sa.Uuid(), nullable=False),
        sa.Column("state", sa.String(10), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("scan_passed_at", sa.DateTime(timezone=True)),
        sa.Column("size_bytes", sa.Integer()),
        sa.Column("content_sha256", sa.String(64)),
        sa.CheckConstraint("kind IN ('profile', 'club')", name="ck_identity_image_kind"),
        sa.CheckConstraint("state IN ('staged', 'active', 'retired')", name="ck_identity_image_state"),
        sa.CheckConstraint("state <> 'active' OR (scan_passed_at IS NOT NULL AND size_bytes IS NOT NULL "
                           "AND content_sha256 IS NOT NULL)", name="ck_identity_image_scan"),
    )
    op.create_index("uq_identity_image_active_owner", "identity_images", ["kind", "owner_id"],
                    unique=True, postgresql_where=sa.text("state = 'active'"))
    op.create_index("ix_identity_image_cleanup", "identity_images", ["state", "created_at", "id"])


def downgrade():
    op.drop_table("identity_images")

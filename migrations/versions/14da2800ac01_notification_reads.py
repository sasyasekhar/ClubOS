"""Add notification read receipts and current/historical publication seek index."""
from alembic import op
import sqlalchemy as sa

revision = "14da2800ac01"
down_revision = "72bcc5a691e3"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "notification_reads",
        sa.Column("account_id", sa.Uuid(), sa.ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("event_key", sa.String(120), primary_key=True),
        sa.Column("academic_year_id", sa.Uuid(), sa.ForeignKey("academic_years.id", ondelete="CASCADE"), nullable=False),
        sa.Column("audit_id", sa.Uuid(), sa.ForeignKey("audit_logs.id", ondelete="CASCADE")),
        sa.Column("read_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_notification_reads_audit_id", "notification_reads", ["audit_id"],
                    postgresql_where=sa.text("audit_id IS NOT NULL"))
    op.create_index("ix_notification_reads_academic_year_id", "notification_reads", ["academic_year_id"])
    op.create_index("ix_activity_feed_created", "activities", ["created_at", "id"])
    op.create_index("ix_publication_cursor", "activity_revisions", ["activity_date", "id"],
                    postgresql_where=sa.text("is_published AND superseded_at IS NULL AND content_purged_at IS NULL"))


def downgrade():
    op.drop_index("ix_activity_feed_created", table_name="activities")
    op.drop_index("ix_publication_cursor", table_name="activity_revisions")
    op.drop_table("notification_reads")

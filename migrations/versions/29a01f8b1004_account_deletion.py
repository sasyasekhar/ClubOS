"""Record deactivation separately from pending personal-data erasure."""
from alembic import op
import sqlalchemy as sa

revision = "29a01f8b1004"
down_revision = "29a01f8b1003"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("account_deletion_requests",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("account_id", sa.Uuid(), sa.ForeignKey("accounts.id"), unique=True, nullable=False),
        sa.Column("status", sa.String(40), nullable=False),
        sa.Column("requested_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False))


def downgrade():
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM account_deletion_requests")):
        raise RuntimeError("Deactivation requests must be retained.")
    op.drop_table("account_deletion_requests")

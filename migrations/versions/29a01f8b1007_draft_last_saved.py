"""Record when an activity draft was last saved."""

import sqlalchemy as sa
from alembic import op

revision = "29a01f8b1007"
down_revision = "29a01f8b1006"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("activity_revisions", sa.Column("last_saved_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("activity_revisions", "last_saved_at")

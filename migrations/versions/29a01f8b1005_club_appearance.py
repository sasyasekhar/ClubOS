"""Add independent visual identity to clubs."""
from alembic import op
import sqlalchemy as sa

revision = "29a01f8b1005"
down_revision = "29a01f8b1004"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("clubs", sa.Column("icon_key", sa.String(40), nullable=False, server_default="users-round"))
    op.add_column("clubs", sa.Column("colour_key", sa.String(20), nullable=False, server_default="forest"))


def downgrade():
    op.drop_column("clubs", "colour_key")
    op.drop_column("clubs", "icon_key")

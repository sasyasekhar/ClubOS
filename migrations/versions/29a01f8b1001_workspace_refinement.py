"""Add optimistic draft versions.

Revision ID: 29a01f8b1001
Revises: 14da2800ac01
"""
from alembic import op
import sqlalchemy as sa

revision = "29a01f8b1001"
down_revision = "14da2800ac01"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("activity_revisions", sa.Column("edit_version", sa.Integer(), server_default="0", nullable=False))


def downgrade():
    op.drop_column("activity_revisions", "edit_version")

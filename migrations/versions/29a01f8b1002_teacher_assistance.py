"""Teacher assignment assistance.

Revision ID: 29a01f8b1002
Revises: 29a01f8b1001
"""
from alembic import op
import sqlalchemy as sa

revision = "29a01f8b1002"
down_revision = "29a01f8b1001"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("teacher_assistance",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("club_id", sa.Uuid(), sa.ForeignKey("clubs.id"), nullable=False),
        sa.Column("requested_by", sa.Uuid(), sa.ForeignKey("accounts.id"), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("membership_id", sa.Uuid(), sa.ForeignKey("club_memberships.id")),
        sa.Column("requested_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('PENDING', 'INVITED', 'RESOLVED', 'DECLINED')", name="ck_teacher_assistance_status"))
    op.create_index("ix_teacher_assistance_club_id", "teacher_assistance", ["club_id"])
    op.create_index("uq_teacher_assistance_open", "teacher_assistance", ["club_id"], unique=True,
                    postgresql_where=sa.text("status IN ('PENDING', 'INVITED')"))


def downgrade():
    op.drop_table("teacher_assistance")

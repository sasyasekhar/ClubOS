"""Keep registration acceptance independently of operational log retention."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "72bcc5a691e3"
down_revision = "2338b805c85a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "registration_acceptances",
        sa.Column("account_id", sa.Uuid(), primary_key=True),
        sa.Column("school_id", sa.Uuid(), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("terms", JSONB(), nullable=False),
        sa.Column("privacy_notice_presented", JSONB(), nullable=False),
        sa.Column("school_terms", JSONB(), nullable=True),
        sa.ForeignKeyConstraint(["school_id", "account_id"], ["accounts.school_id", "accounts.id"],
                                name="fk_registration_acceptance_school_account"),
    )


def downgrade() -> None:
    op.drop_table("registration_acceptances")

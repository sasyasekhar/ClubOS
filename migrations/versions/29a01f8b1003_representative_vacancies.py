"""Preserve application rounds when student positions become vacant."""
from alembic import op
import sqlalchemy as sa

revision = "29a01f8b1003"
down_revision = "29a01f8b1002"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("clubs", sa.Column("representative_generation", sa.Integer(), server_default="0", nullable=False))
    op.add_column("representative_applications", sa.Column("generation", sa.Integer(), server_default="0", nullable=False))
    op.drop_constraint("uq_representative_application_club_applicant", "representative_applications")
    op.create_unique_constraint("uq_representative_application_club_applicant", "representative_applications",
                                ["club_id", "applicant_account_id", "generation"])
    op.drop_index("uq_one_selected_representative_application_per_club", table_name="representative_applications")
    op.create_index("uq_one_selected_representative_application_per_club", "representative_applications",
                    ["club_id", "generation"], unique=True, postgresql_where=sa.text("status = 'SELECTED'"))


def downgrade():
    connection = op.get_bind()
    if connection.scalar(sa.text("SELECT count(*) FROM representative_applications WHERE generation > 0")):
        raise RuntimeError("Later application rounds must be retained.")
    op.drop_index("uq_one_selected_representative_application_per_club", table_name="representative_applications")
    op.create_index("uq_one_selected_representative_application_per_club", "representative_applications",
                    ["club_id"], unique=True, postgresql_where=sa.text("status = 'SELECTED'"))
    op.drop_constraint("uq_representative_application_club_applicant", "representative_applications")
    op.create_unique_constraint("uq_representative_application_club_applicant", "representative_applications",
                                ["club_id", "applicant_account_id"])
    op.drop_column("representative_applications", "generation")
    op.drop_column("clubs", "representative_generation")

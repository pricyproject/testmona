"""Store the log text submitted with a test result."""

import sqlalchemy as sa
from alembic import op

revision = "add_test_result_logs"
down_revision = "add_user_profile_fields"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("test_results", sa.Column("logs", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("test_results", "logs")

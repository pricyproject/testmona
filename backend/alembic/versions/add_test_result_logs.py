"""Store the log text submitted with a test result."""

import sqlalchemy as sa
from alembic import op

from app.services.migration_helpers import add_column_if_missing, drop_column_if_exists

revision = "add_test_result_logs"
down_revision = "add_user_profile_fields"
branch_labels = None
depends_on = None


def upgrade() -> None:
    add_column_if_missing(op, "test_results", sa.Column("logs", sa.Text(), nullable=True))


def downgrade() -> None:
    drop_column_if_exists(op, "test_results", "logs")

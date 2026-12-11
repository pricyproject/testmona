"""Add per-(entity, project) project_seq high-water counters

Revision ID: add_project_seq_counters
Revises: add_test_result_logs
Create Date: 2026-12-11

Allocation was ``MAX(project_seq)+1``, which reuses a number when the row
holding the current max is hard-deleted. ``project_seq_counters`` records the
highest seq ever allocated per entity+project so numbers are never reused.
Backfilled from each seq table's current per-project maximum (idempotent).
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect

from app.services.migration_helpers import table_exists

revision = "add_project_seq_counters"
down_revision = "add_test_result_logs"
branch_labels = None
depends_on = None

# Tables carrying project_seq with a real project_id (test_cases included via
# its denormalised column).
_SEQ_TABLES = [
    "custom_field_definitions",
    "shared_steps",
    "global_parameters",
    "test_datasets",
    "test_suites",
    "test_cases",
    "test_runs",
    "matrix_runs",
    "requirement_folders",
    "requirements",
    "test_plans",
    "milestones",
    "execution_environments",
    "doc_spaces",
    "docs",
    "test_type_definitions",
    "priority_definitions",
    "shared_step_templates",
    "defects",
]


def upgrade() -> None:
    conn = op.get_bind()
    insp = inspect(conn)
    if "project_seq_counters" not in insp.get_table_names():
        op.create_table(
            "project_seq_counters",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("entity", sa.String(length=100), nullable=False),
            sa.Column("project_id", sa.Integer(), nullable=False),
            sa.Column("value", sa.Integer(), nullable=False, server_default="0"),
            sa.ForeignKeyConstraint(["project_id"], ["projects.id"]),
            sa.UniqueConstraint(
                "entity", "project_id", name="uq_project_seq_counters_entity_project"
            ),
        )
    for table in _SEQ_TABLES:
        if not table_exists(conn, table):
            continue
        cols = [c["name"] for c in inspect(conn).get_columns(table)]
        if "project_seq" not in cols or "project_id" not in cols:
            continue
        conn.execute(
            sa.text(
                f"INSERT INTO project_seq_counters (entity, project_id, value) "
                f"SELECT :entity, project_id, COALESCE(MAX(project_seq), 0) "
                f"FROM {table} WHERE project_id IS NOT NULL GROUP BY project_id"
            ),
            {"entity": table},
        )


def downgrade() -> None:
    op.drop_table("project_seq_counters")

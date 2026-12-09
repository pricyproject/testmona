"""Post-create bookkeeping shared by every test-case creation path.

A test case is only fully created once it has its initial revision, an audit
entry, and an auto-watch for its author. Keeping this in one place stops the
requirement-detail flow from producing cases that are missing the history that
the regular test-case endpoint records.
"""

import logging

from sqlalchemy.orm import Session

from .. import crud
from ..models import AuditAction, EntityType, TestCase
from ..schema_modules.integrations_settings import TestCaseRevisionCreate
from ..schemas_audit import AuditTrailCreate
from . import watch_service
from .audit_service import get_audit_service

logger = logging.getLogger(__name__)

INITIAL_REVISION_REASON = "Initial version"
CREATED_FIELDS = {"created": "created"}


def initialize_created_test_case(
    db: Session,
    *,
    test_case: TestCase,
    project_id: int,
    actor_id: int,
) -> None:
    """Record revision, audit, and watch rows for a freshly created case.

    Every step is best-effort: bookkeeping must never undo the case itself.
    """
    try:
        crud.create_test_case_revision(
            db,
            TestCaseRevisionCreate(
                test_case_id=test_case.id,
                title=test_case.title,
                description=test_case.description,
                test_type=test_case.test_type,
                preconditions=test_case.preconditions,
                steps=test_case.steps,
                expected_result=test_case.expected_result,
                priority=test_case.priority,
                tags=test_case.tags_cache,
                changed_fields=CREATED_FIELDS,
                change_reason=INITIAL_REVISION_REASON,
                created_by=test_case.created_by or actor_id,
            ),
        )
    except Exception:
        db.rollback()
        logger.exception("Failed to create initial revision for test case %s", test_case.id)

    try:
        get_audit_service(db).create_audit_trail(
            AuditTrailCreate(
                user_id=actor_id,
                action=AuditAction.CREATE.value,
                entity_type=EntityType.TEST_CASE.value,
                entity_id=test_case.id,
                project_id=project_id,
                description=f"Test case created: {test_case.title or 'Untitled'}",
            )
        )
    except Exception:
        db.rollback()
        logger.exception("Failed to audit creation of test case %s", test_case.id)

    watch_service.auto_watch(
        db,
        entity_type=watch_service.TEST_CASE,
        entity_id=test_case.id,
        user_ids=[test_case.created_by or actor_id],
    )

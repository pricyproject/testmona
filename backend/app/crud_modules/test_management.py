from sqlalchemy.orm import Session, joinedload, noload, selectinload
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy import func, or_, text
from sqlalchemy.exc import IntegrityError, OperationalError
from typing import Callable, List, Optional, Sequence
from datetime import datetime, timedelta, timezone
import logging
import re
from .. import schemas
from ..models import TestExecution
from ..retry_utils import seq_conflict_retry
from ..services.execution_timing import COMPLETED_RESULT_STATUSES, apply_test_result_execution_timing
from ..services.user_lifecycle import (
    create_user_invitation,
    delete_user_invitation,
    get_onboarding_checklist,
    get_user_invitation,
    get_user_invitation_by_token,
    get_user_invitations,
    initialize_onboarding_checklist,
    mark_invitation_as_used,
    update_onboarding_task,
)
from ..models import Project, TestSuite, TestCase, TestCaseStep, TestRun, TestResult, User, Role, CustomFieldDefinition, CustomFieldValue, CustomFieldType, JiraIntegration, JiraIssue, Requirement, Defect, TestPlan, Milestone, TraceabilityMatrix, CoverageReport, Notification, TestCaseSection, SharedStep, GlobalParameter, TestDataset, TestMindmap, ImpactAnalysis, ExecutionEnvironment, ExecutionLog, TestSchedule, ExecutionEngine, TestRunEnvironment, DefectComment, DefectAttachment, DefectHistory, DefectWorkflow, DefectTemplate, TestResultDefectLink, DefectLinkType, DefectStatus, DefectSeverity, DefectPriority, IssueTrackerIntegration, SyncLog, KPIData, TestStepResult, ShareableReport, RootCauseAnalysis, DashboardWidget, TestCaseRevision, RequirementStatus, Priority, EntityType, TestTypeDefinition, PriorityDefinition, SharedStepTemplate, TestExecutionSettings, NotificationSettings, AutomationSettings, SystemSettings, requirement_test_case_links, requirement_test_plan_links, RequirementVersion, RequirementChatConversation, RequirementChatMessage, RequirementFolder
from ..schemas import (
    ProjectCreate, ProjectUpdate,
    TestSuiteCreate, TestSuiteUpdate,
    TestCaseCreate, TestCaseUpdate,
    TestRunCreate, TestRunUpdate,
    TestResultCreate, TestResultUpdate,
    UserCreate, UserUpdate,
    CustomFieldDefinitionCreate, CustomFieldDefinitionUpdate,
    CustomFieldValueCreate, CustomFieldValueUpdate,
    JiraIntegrationCreate, JiraIntegrationUpdate,
    JiraIssueCreate, JiraIssueUpdate,
    RequirementCreate, RequirementUpdate,
    DefectCreate, DefectUpdate,
    TestPlanCreate, TestPlanUpdate,
    MilestoneCreate, MilestoneUpdate,
    TraceabilityMatrixCreate,
    CoverageReportCreate,
    NotificationCreate, NotificationUpdate,
    TestCaseSectionCreate, TestCaseSectionUpdate,
    TestCaseRevisionCreate,
    TestCaseStepCreate, TestCaseStepUpdate,
    KPIDataCreate, TestStepResultCreate, ShareableReportCreate, RootCauseAnalysisCreate,
    DashboardWidgetCreate,
    TestTypeDefinitionCreate, TestTypeDefinitionUpdate,
    PriorityDefinitionCreate, PriorityDefinitionUpdate,
    SharedStepTemplateCreate, SharedStepTemplateUpdate,
    TestExecutionSettingsCreate, TestExecutionSettingsUpdate,
    NotificationSettingsCreate, NotificationSettingsUpdate,
    AutomationSettingsCreate, AutomationSettingsUpdate,
    SystemSettingsCreate, SystemSettingsUpdate
)

from .deletion_helpers import delete_test_run_dependents as _delete_test_run_dependents
from .deletion_helpers import delete_rows_with_dependents
from .projects import *

logger = logging.getLogger(__name__)


class TestSuiteDeletionConflict(ValueError):
    """Deleting a suite would remove execution history or linked defects."""


def get_test_suite(db: Session, test_suite_id: int):
    return db.query(TestSuite).filter(TestSuite.id == test_suite_id).first()


def get_test_suites(
    db: Session,
    project_id: Optional[int] = None,
    skip: int = 0,
    limit: int = 100,
    project_ids: Optional[List[int]] = None,
):
    query = db.query(TestSuite)
    # Explicit None check so callers can scope to project_id=0 without it being silently ignored
    if project_id is not None:
        query = query.filter(TestSuite.project_id == project_id)
    # Access scoping for project-less listings: filter in SQL so pagination stays honest.
    if project_ids is not None:
        query = query.filter(TestSuite.project_id.in_(project_ids))
    return query.order_by(TestSuite.created_at.desc(), TestSuite.id.desc()).offset(skip).limit(limit).all()


def create_test_suite(db: Session, test_suite: TestSuiteCreate) -> TestSuite:
    payload = test_suite.model_dump()
    # test_case_ids is handled separately below; remove it before constructing the model
    requested_case_ids = payload.pop("test_case_ids", None) or []

    db_test_suite = TestSuite(**payload)
    db.add(db_test_suite)
    if requested_case_ids:
        db.flush()
        # Only move cases that live in the same project and aren't soft-deleted.
        project_suites = db.query(TestSuite.id).filter(TestSuite.project_id == db_test_suite.project_id)
        db.query(TestCase).filter(
            TestCase.id.in_(requested_case_ids),
            TestCase.test_suite_id.in_(project_suites.statement),
            TestCase.is_deleted.is_not(True),
        ).update(
            {"test_suite_id": db_test_suite.id, "section_id": None, "project_id": db_test_suite.project_id},
            synchronize_session=False,
        )
    safe_commit(db)
    db.refresh(db_test_suite)
    return db_test_suite


def clone_test_suite(db: Session, source: TestSuite, new_name: str, created_by: int) -> TestSuite:
    """Deep-copy a suite into the same project: section tree, cases, steps and tags.

    A copy, not a move: the source suite and everything in it is left untouched.
    """
    from .tags import split_tag_names

    new_suite = TestSuite(
        name=new_name,
        description=source.description,
        project_id=source.project_id,
        status=source.status,
    )
    db.add(new_suite)
    db.flush()

    # Clone parents before children regardless of how order_index/id happen to
    # sort (a section moved under a newer parent would otherwise be copied as a
    # root). Repeat until every section whose parent is in this suite has been
    # mapped; any leftover cycle is copied as roots so the loop always ends.
    section_id_map: dict[int, int] = {}
    source_sections = (
        db.query(TestCaseSection)
        .filter(TestCaseSection.test_suite_id == source.id)
        .order_by(TestCaseSection.order_index, TestCaseSection.id)
        .all()
    )
    pending = {section.id: section for section in source_sections}

    def _clone_section(section: TestCaseSection, parent_clone_id: int | None) -> None:
        new_section = TestCaseSection(
            name=section.name,
            description=section.description,
            test_suite_id=new_suite.id,
            parent_section_id=parent_clone_id,
            order_index=section.order_index or 0,
            is_active=section.is_active if section.is_active is not None else True,
        )
        db.add(new_section)
        db.flush()
        section_id_map[section.id] = new_section.id

    while pending:
        ready = [
            section
            for section in pending.values()
            if not section.parent_section_id or section.parent_section_id not in pending
        ]
        # If no section was ready, break the legacy cycle at one node.
        for section in ready or [next(iter(pending.values()))]:
            _clone_section(section, section_id_map.get(section.parent_section_id))
            pending.pop(section.id)

    source_cases = (
        db.query(TestCase)
        .options(selectinload(TestCase.test_steps), selectinload(TestCase.tags))
        .filter(
            TestCase.test_suite_id == source.id,
            ((TestCase.is_deleted.is_(None)) | (TestCase.is_deleted.is_(False))),
        )
        .order_by(TestCase.order_index, TestCase.id)
        .all()
    )
    for case in source_cases:
        # A section that wasn't copied (drifted to another suite) leaves the case at root.
        cloned_section_id = section_id_map.get(case.section_id) if case.section_id else None
        create_test_case(
            db,
            # The stored text has already gone through input sanitization.
            test_case=TestCaseCreate.model_construct(
                title=case.title,
                description=case.description,
                test_type=case.test_type or "manual",
                preconditions=case.preconditions,
                steps=case.steps,
                expected_result=case.expected_result,
                priority=case.priority or "medium",
                status=case.status or "active",
                reference=case.reference,
                tags=[tag.name for tag in case.tags] or split_tag_names(case.tags_cache),
                test_suite_id=new_suite.id,
                section_id=cloned_section_id,
                order_index=case.order_index or 0,
                is_multistep=bool(case.is_multistep),
                dataset_id=case.dataset_id,
                test_steps=[
                    TestCaseStepCreate(
                        step_number=step.step_number,
                        action=step.action or "",
                        expected_result=step.expected_result or "",
                        step_type=step.step_type or "manual",
                        data=step.data,
                        order_index=step.order_index,
                    )
                    for step in case.test_steps
                ] or None,
            ),
            created_by=created_by,
            commit=False,
        )

    safe_commit(db)
    db.refresh(new_suite)
    return new_suite


def get_test_case_counts_by_suite(db: Session, suite_ids: List[int]) -> dict:
    """Return {suite_id: count_of_non_deleted_test_cases} for a list of suite ids."""
    if not suite_ids:
        return {}
    rows = (
        db.query(TestCase.test_suite_id, func.count(TestCase.id))
        .filter(
            TestCase.test_suite_id.in_(suite_ids),
            ((TestCase.is_deleted.is_(None)) | (TestCase.is_deleted.is_(False))),
        )
        .group_by(TestCase.test_suite_id)
        .all()
    )
    return {sid: int(cnt or 0) for sid, cnt in rows}


def get_section_counts_by_suite(db: Session, suite_ids: List[int]) -> dict:
    """Return {suite_id: section_count} so delete affordances can match the API."""
    if not suite_ids:
        return {}
    rows = (
        db.query(TestCaseSection.test_suite_id, func.count(TestCaseSection.id))
        .filter(TestCaseSection.test_suite_id.in_(suite_ids))
        .group_by(TestCaseSection.test_suite_id)
        .all()
    )
    return {sid: int(cnt or 0) for sid, cnt in rows}


def update_test_suite(db: Session, test_suite_id: int, test_suite: TestSuiteUpdate):
    db_test_suite = db.query(TestSuite).filter(TestSuite.id == test_suite_id).first()
    if db_test_suite:
        for key, value in test_suite.model_dump(exclude_unset=True).items():
            setattr(db_test_suite, key, value)
        safe_commit(db)
        db.refresh(db_test_suite)
    return db_test_suite


def delete_test_suite(db: Session, test_suite_id: int) -> TestSuite | None:
    db_test_suite = db.query(TestSuite).filter(TestSuite.id == test_suite_id).with_for_update().first()
    if not db_test_suite:
        return None
    # The route's "must be empty" check ignores soft-deleted cases, but
    # TestCase.test_suite_id is NOT NULL, so those rows would still block the
    # hard delete. The purge is only safe if it cannot remove execution
    # history or defects that live outside the suite.
    soft_deleted_case_ids = [
        row[0]
        for row in db.query(TestCase.id)
        .filter(TestCase.test_suite_id == test_suite_id, TestCase.is_deleted.is_(True))
        .with_for_update()
        .all()
    ]
    if soft_deleted_case_ids:
        for model in (TestResult, TestExecution, Defect):
            dependency = db.query(model.id).filter(
                model.test_case_id.in_(soft_deleted_case_ids)
            ).with_for_update().first()
            if dependency is not None:
                raise TestSuiteDeletionConflict(
                    "Deleted cases in this suite still have execution history or linked defects. Archive the suite instead."
                )
        # Drop the rows from the session as well as the table: leaving them in
        # the identity map keeps the suite->test_cases relationship loaded, and
        # the flush below would then try to NULL their NOT NULL suite FK.
        for stale_case in (
            db.query(TestCase)
            .filter(TestCase.id.in_(soft_deleted_case_ids))
            .all()
        ):
            db.expunge(stale_case)

        delete_rows_with_dependents(db, "test_cases", soft_deleted_case_ids)
        db.expire(db_test_suite)

    # Bare delete fails with an integrity error when live test_cases/sections
    # still reference this suite — the route is expected to enforce the
    # "must be empty" rule via a 409 before we reach this point.
    db.delete(db_test_suite)
    safe_commit(db)
    return db_test_suite


def get_test_case(db: Session, test_case_id: int):
    return db.query(TestCase).options(
        joinedload(TestCase.test_suite).joinedload(TestSuite.project),
        joinedload(TestCase.section),
        joinedload(TestCase.creator),
        selectinload(TestCase.custom_field_values)
    ).filter(TestCase.id == test_case_id).first()


def get_test_cases(db: Session, test_suite_id: Optional[int] = None, section_id: Optional[int] = None, skip: int = 0, limit: int = 100):
    from sqlalchemy.orm import joinedload

    query = db.query(TestCase).options(
        joinedload(TestCase.test_suite).joinedload(TestSuite.project),
        joinedload(TestCase.section),
        joinedload(TestCase.creator),
        selectinload(TestCase.custom_field_values)
    ).filter(
        ((TestCase.is_deleted.is_(None)) | (TestCase.is_deleted.is_(False)))
    )
    if test_suite_id is not None:
        query = query.filter(TestCase.test_suite_id == test_suite_id)
    if section_id is not None:
        query = query.filter(TestCase.section_id == section_id)
    return query.offset(skip).limit(limit).all()


def create_test_case(
    db: Session, test_case: TestCaseCreate, created_by: int, *, commit: bool = True,
) -> TestCase:
    from .tags import resolve_or_create_tags, sync_tags_cache

    # Extract test_steps and tags from the create schema; both need post-insert
    # handling (steps need the case id; tags need the denormalised project_id).
    test_steps_data = test_case.test_steps
    tag_names = test_case.tags
    test_case_dict = test_case.model_dump(exclude={'test_steps', 'tags'})

    db_test_case = TestCase(**test_case_dict)
    db_test_case.created_by = created_by

    # If multi-step data is provided, set is_multistep flag
    if test_steps_data and len(test_steps_data) > 0:
        db_test_case.is_multistep = True

    db.add(db_test_case)
    db.flush()  # listener denormalises project_id from the suite here

    # Resolve tag names to normalized Tag rows now that project_id is populated.
    if tag_names:
        db_test_case.tags = resolve_or_create_tags(
            db, db_test_case.project_id, tag_names, created_by=created_by
        )
        sync_tags_cache(db_test_case)

    # Create test steps if provided (multi-step support)
    if test_steps_data and len(test_steps_data) > 0:
        for step_data in test_steps_data:
            step_dict = step_data.model_dump(exclude={'test_case_id'})
            db_step = TestCaseStep(**step_dict, test_case_id=db_test_case.id)
            db.add(db_step)

    if commit:
        safe_commit(db)
        db.refresh(db_test_case)
    return db_test_case


def update_test_case(db: Session, test_case_id: int, test_case: TestCaseUpdate):
    from .tags import resolve_or_create_tags, sync_tags_cache

    db_test_case = db.query(TestCase).filter(TestCase.id == test_case_id).first()
    if db_test_case:
        data = test_case.model_dump(exclude_unset=True)
        # Tags are a relationship, not a scalar column — resolve names → Tag rows.
        # Presence of the key (even as []) means "set to exactly this"; absence
        # (exclude_unset) leaves the existing tags untouched.
        tags_provided = 'tags' in data
        tag_names = data.pop('tags', None)
        for key, value in data.items():
            setattr(db_test_case, key, value)
        if tags_provided:
            db_test_case.tags = resolve_or_create_tags(
                db, db_test_case.project_id, tag_names or []
            )
            sync_tags_cache(db_test_case)
        safe_commit(db)
        db.refresh(db_test_case)
    return db_test_case


def delete_test_case(
    db: Session, test_case_id: int, *, expected_suite_id: int | None = None,
    on_run_completed: Optional[Callable[[TestRun], None]] = None,
) -> TestCase | None:
    # Runs holding a result for this case must be recomputed once the case is
    # soft-deleted: their results stop counting (see get_test_results), so the
    # deletion can be the write that completes (or reopens) the run. Capture
    # the run ids up front, before the flag flips.
    affected_run_ids = [
        row[0]
        for row in db.query(TestResult.test_run_id)
        .filter(
            TestResult.test_case_id == test_case_id,
            TestResult.test_run_id.isnot(None),
        )
        .distinct()
        .order_by(TestResult.test_run_id.asc())
        .all()
    ]

    def _recompute_affected_runs() -> None:
        for run_id in affected_run_ids:
            run = lock_test_run_for_results(db, run_id)
            commit_test_run_results(db, run, on_completed=on_run_completed)

    if expected_suite_id is not None:
        deleted = db.query(TestCase).filter(
            TestCase.id == test_case_id,
            TestCase.test_suite_id == expected_suite_id,
            TestCase.is_deleted.is_not(True),
        ).update({TestCase.is_deleted: True}, synchronize_session=False)
        if not deleted:
            return None
        safe_commit(db)
        _recompute_affected_runs()
        return db.get(TestCase, test_case_id)

    db_test_case = db.query(TestCase).filter(TestCase.id == test_case_id).first()
    if db_test_case:
        db_test_case.is_deleted = True
        safe_commit(db)
        _recompute_affected_runs()
        db.refresh(db_test_case)
    return db_test_case


# Test Case Step CRUD functions
def get_test_case_steps(db: Session, test_case_id: int):
    return db.query(TestCaseStep).filter(TestCaseStep.test_case_id == test_case_id).order_by(TestCaseStep.step_number).all()


def get_test_case_step(db: Session, step_id: int):
    return db.query(TestCaseStep).filter(TestCaseStep.id == step_id).first()


def create_test_case_step(db: Session, step: schemas.TestCaseStepCreate):
    step_dict = step.model_dump()
    if not step_dict.get('test_case_id'):
        raise ValueError('test_case_id is required when creating a standalone test case step')

    db_step = TestCaseStep(**step_dict)
    db.add(db_step)
    safe_commit(db)
    db.refresh(db_step)
    return db_step


def create_test_case_steps(db: Session, test_case_id: int, steps: List[schemas.TestCaseStepCreate]):
    # Delete existing steps for this test case
    db.query(TestCaseStep).filter(TestCaseStep.test_case_id == test_case_id).delete()
    
    # Create new steps
    db_steps = []
    for step_data in steps:
        step_dict = step_data.model_dump(exclude={'test_case_id'})
        db_step = TestCaseStep(**step_dict, test_case_id=test_case_id)
        db.add(db_step)
        db_steps.append(db_step)
    
    safe_commit(db)
    for step in db_steps:
        db.refresh(step)
    return db_steps


def update_test_case_step(db: Session, step_id: int, step: schemas.TestCaseStepUpdate):
    db_step = db.query(TestCaseStep).filter(TestCaseStep.id == step_id).first()
    if db_step:
        for key, value in step.model_dump(exclude_unset=True).items():
            setattr(db_step, key, value)
        safe_commit(db)
        db.refresh(db_step)
    return db_step


def delete_test_case_step(db: Session, step_id: int):
    db_step = db.query(TestCaseStep).filter(TestCaseStep.id == step_id).first()
    if db_step:
        db.delete(db_step)
        safe_commit(db)
    return db_step


def get_test_case_with_steps(db: Session, test_case_id: int):
    test_case = db.query(TestCase).options(
        joinedload(TestCase.test_suite).joinedload(TestSuite.project),
        joinedload(TestCase.section),
        joinedload(TestCase.test_steps)
    ).filter(TestCase.id == test_case_id).first()
    return test_case


def get_test_run(db: Session, test_run_id: int):
    return db.query(TestRun).options(joinedload(TestRun.assignee)).filter(TestRun.id == test_run_id).first()


def get_test_runs(
    db: Session,
    project_id: Optional[int] = None,
    skip: int = 0,
    limit: int = 100,
    search: Optional[str] = None,
    status: Optional[str] = None,
    priority: Optional[str] = None,
    assigned_to: Optional[int] = None,
    test_plan_id: Optional[int] = None,
    milestone_id: Optional[int] = None,
    environment_id: Optional[int] = None,
    project_ids: Optional[List[int]] = None,
):
    query = db.query(TestRun).options(joinedload(TestRun.assignee))
    # Explicit None checks so project_id=0 / assigned_to=0 (now rejected at the
    # route) can never be silently ignored by truthiness.
    if project_id is not None:
        query = query.filter(TestRun.project_id == project_id)
    if project_ids is not None:
        query = query.filter(TestRun.project_id.in_(project_ids))
    if search:
        query = query.filter(
            or_(
                TestRun.name.icontains(search.strip(), autoescape=True),
                TestRun.description.icontains(search.strip(), autoescape=True),
            )
        )
    if status:
        query = query.filter(TestRun.status == status)
    if priority:
        query = query.filter(TestRun.priority == priority)
    if assigned_to is not None:
        query = query.filter(TestRun.assigned_to == assigned_to)
    if test_plan_id is not None:
        query = query.filter(TestRun.test_plan_id == test_plan_id)
    if milestone_id is not None:
        query = query.outerjoin(TestPlan, TestRun.test_plan_id == TestPlan.id).filter(
            or_(TestRun.milestone_id == milestone_id, TestPlan.milestone_id == milestone_id)
        )
    if environment_id is not None:
        query = query.filter(TestRun.environment_id == environment_id)
    query = query.order_by(TestRun.created_at.desc(), TestRun.id.desc())
    return query.offset(skip).limit(limit).all()


def create_test_run(
    db: Session, test_run: TestRunCreate, *, case_ids: Sequence[int] = ()
) -> TestRun:
    # Convert assigned_to from string to int if needed
    test_run_data = test_run.model_dump()
    if test_run_data.get('assigned_to') and isinstance(test_run_data['assigned_to'], str):
        test_run_data['assigned_to'] = int(test_run_data['assigned_to'])
    
    # Create TestRun without relationship handling
    db_test_run = TestRun(
        name=test_run_data['name'],
        description=test_run_data.get('description'),
        project_id=test_run_data['project_id'],
        test_plan_id=test_run_data.get('test_plan_id'),
        milestone_id=test_run_data.get('milestone_id'),
        # A freshly created run has made no progress yet: its status is
        # derived from results (pending -> running -> completed), so a
        # client-supplied status such as "completed" is ignored instead of
        # producing a completed run full of not-started results.
        status='pending',
        # environment=test_run_data.get('environment'),  # Temporarily disabled
        environment_id=test_run_data.get('environment_id'),
        assigned_to=test_run_data.get('assigned_to'),
        priority=test_run_data.get('priority'),
        estimated_duration=test_run_data.get('estimated_duration'),
        schedule_id=test_run_data.get('schedule_id')
    )
    
    db.add(db_test_run)
    if case_ids:
        db.flush()
        db.add_all([
            TestResult(test_run_id=db_test_run.id, test_case_id=case_id, status="not_started")
            for case_id in case_ids
        ])
    safe_commit(db)
    db.refresh(db_test_run)
    return db_test_run


def create_test_suite_run(db: Session, test_suite: TestSuite, test_cases: List[TestCase], run_data: schemas.TestSuiteRunCreate):
    """Create a test run and its initial results atomically for a suite."""
    if not test_cases:
        raise ValueError("Cannot create a test run for a suite with no test cases")

    run_values = run_data.model_dump(exclude_unset=True)
    db_test_run = TestRun(
        name=run_values.get("name") or f"Test Run - {test_suite.name}"[:TestRun.__table__.c.name.type.length],
        description=run_values.get("description") or f"Test run for {test_suite.name}",
        project_id=test_suite.project_id,
        status="pending",
        assigned_to=run_values.get("assigned_to"),
        priority=run_values.get("priority") or "medium",
        estimated_duration=run_values.get("estimated_duration"),
    )
    db.add(db_test_run)
    db.flush()

    test_results = [
        TestResult(
            test_run_id=db_test_run.id,
            test_case_id=test_case.id,
            status="not_started",
        )
        for test_case in test_cases
    ]
    db.add_all(test_results)
    safe_commit(db)
    db.refresh(db_test_run)
    return db_test_run


def _normalize_run_status(value) -> str:
    return str(value or "").strip().lower().replace("-", "_")


def _emit_run_completion(db: Session, run: TestRun, prior_status: str) -> None:
    if _normalize_run_status(run.status) != "completed" or prior_status == "completed":
        return
    try:
        from ..services.webhook_service import emit_event

        emit_event(db, project_id=run.project_id, event="test_run.completed", payload={
            "event": "test_run.completed",
            "occurred_at": datetime.now(timezone.utc).isoformat(),
            "test_run": {
                "id": run.id,
                "name": run.name,
                "project_id": run.project_id,
                "test_plan_id": run.test_plan_id,
                "milestone_id": run.milestone_id,
                "status": run.status,
                "started_at": run.started_at.isoformat() if run.started_at else None,
                "completed_at": run.completed_at.isoformat() if run.completed_at else None,
            },
        })
    except Exception:
        logger.exception("Failed to emit test_run.completed")


def update_test_run(db: Session, test_run_id: int, test_run: TestRunUpdate):
    db_test_run = db.query(TestRun).filter(TestRun.id == test_run_id).with_for_update().first()
    if db_test_run:
        prior_status = _normalize_run_status(db_test_run.status)
        prior_milestone_id = db_test_run.milestone_id
        prior_test_plan_id = db_test_run.test_plan_id
        for key, value in test_run.model_dump(exclude_unset=True).items():
            setattr(db_test_run, key, value)
        safe_commit(db)
        db.refresh(db_test_run)
        # Refresh both the new and any previous milestone so progress follows a
        # run when it is re-linked to a different milestone/plan (the old one
        # loses the run's contribution, the new one gains it).
        affected = {
            db_test_run.milestone_id,
            prior_milestone_id,
            _milestone_id_for_plan(db, db_test_run.test_plan_id),
            _milestone_id_for_plan(db, prior_test_plan_id),
        }
        _refresh_milestones_by_ids(db, affected)
        _emit_run_completion(db, db_test_run, prior_status)
    return db_test_run


def delete_test_run(db: Session, test_run_id: int, *, commit: bool = True):
    db_test_run = db.query(TestRun).filter(TestRun.id == test_run_id).first()
    if db_test_run:
        affected = {
            db_test_run.milestone_id,
            _milestone_id_for_plan(db, db_test_run.test_plan_id),
        }
        # Remove dependent rows first: test_results.test_run_id is NOT NULL, so
        # the ORM's default null-out cascade would fail the moment a run has
        # results; MariaDB additionally enforces the FKs on the other tables.
        _delete_test_run_dependents(db, [test_run_id])

        db.delete(db_test_run)
        if commit:
            safe_commit(db)
            _refresh_milestones_by_ids(db, affected)
        else:
            # Caller owns the transaction (e.g. matrix delete): flush so later
            # deletes see this row gone, but defer commit/milestone refresh.
            db.flush()
    return db_test_run


def get_test_result(db: Session, test_result_id: int):
    return db.query(TestResult).options(
        joinedload(TestResult.test_case).joinedload(TestCase.section),
        joinedload(TestResult.executor),
    ).filter(TestResult.id == test_result_id).first()


def get_test_results(db: Session, test_run_id: Optional[int] = None, test_case_id: Optional[int] = None, skip: int = 0, limit: Optional[int] = 100):
    query = db.query(TestResult).options(
        joinedload(TestResult.test_case).joinedload(TestCase.section),
        joinedload(TestResult.test_case).selectinload(TestCase.custom_field_values),
        joinedload(TestResult.executor),
        selectinload(TestResult.defect_links).joinedload(TestResultDefectLink.defect),
    ).filter(
        TestResult.test_case_id.isnot(None),
        TestResult.test_run_id.isnot(None),
        # Exclude results whose test case has been soft-deleted (or no longer
        # exists). Keeping them surfaces "ghost" cases in run listings and feeds
        # deleted cases into the execution prev/next navigation, which then 404
        # on load.
        TestResult.test_case.has(
            (TestCase.is_deleted.is_(None)) | (TestCase.is_deleted.is_(False))
        ),
    )
    if test_run_id is not None:
        query = query.filter(TestResult.test_run_id == test_run_id)
    if test_case_id is not None:
        query = query.filter(TestResult.test_case_id == test_case_id)
    return query.order_by(TestResult.id.asc()).offset(skip).limit(limit).all()


def lock_test_run_for_results(db: Session, test_run_id: int) -> Optional[TestRun]:
    return db.query(TestRun).filter(TestRun.id == test_run_id).populate_existing().with_for_update().first()


def commit_test_run_results(
    db: Session, run: Optional[TestRun], *, on_completed: Optional[Callable[[TestRun], None]] = None,
) -> None:
    """Commit result writes, their run status, and lifecycle timestamps together."""
    from ..services.milestone_service import recompute_milestones_for_test_run

    if run is None:
        safe_commit(db)
        return
    prior_status = _normalize_run_status(run.status)
    # Include the manual outcome statuses too: after TestRunUpdate validation
    # they remain reachable, and result writes must still recompute the run.
    if prior_status in {"pending", "running", "in_progress", "completed", "passed", "failed", "skipped", "blocked"}:
        # The session factory uses autoflush=False, so the pending result
        # write (create/update/delete) that triggered this recompute is not
        # yet in the database. Without flushing, the outcomes query sees the
        # pre-write state: a just-deleted not-started result still counts
        # (run stuck "running"), and a just-completed result is invisible
        # (run lags one write behind). Flush so the query reflects this write.
        db.flush()
        outcomes = (
            db.query(TestResult.status, TestResult.execution_started_at, TestResult.executed_at)
            .filter(
                TestResult.test_run_id == run.id,
                TestResult.test_case.has(or_(TestCase.is_deleted.is_(False), TestCase.is_deleted.is_(None))),
            ).with_for_update().all()
        )
        finished = [row.executed_at for row in outcomes if _normalize_run_status(row.status) in COMPLETED_RESULT_STATUSES]
        # Legacy/imported rows can be completed without an executed_at stamp;
        # max()/min() over a mix of None and datetimes would raise TypeError.
        finished_times = [stamp for stamp in finished if stamp is not None]
        starts = [row.execution_started_at for row in outcomes if row.execution_started_at is not None]
        if outcomes and len(finished) == len(outcomes):
            run.status = "completed"
            if not run.completed_at and prior_status != "completed":
                run.completed_at = max(finished_times) if finished_times else datetime.now(timezone.utc)
        elif finished or starts:
            run.status = "running"
            run.completed_at = None
        else:
            run.status = "pending"
            run.started_at = None
            run.completed_at = None
        # Backfill started_at whenever the run is underway and has none (e.g.
        # legacy/imported rows), not only on the write that flips the status.
        if run.status != "pending" and not run.started_at:
            run.started_at = min(starts or finished_times) if (starts or finished_times) else None
    safe_commit(db)
    try:
        recompute_milestones_for_test_run(db, run)
    except Exception:
        db.rollback()
        logger.exception("Failed to refresh milestones for test run %s", run.id)
    _emit_run_completion(db, run, prior_status)
    if on_completed and prior_status != "completed" and run.status == "completed":
        on_completed(run)


def _refresh_milestones_by_ids(db: Session, milestone_ids):
    """Recompute stored progress for an explicit set of milestone ids. Used when
    a run is re-linked and we must refresh both the milestone it left and the one
    it joined."""
    ids = {mid for mid in milestone_ids if mid}
    if not ids:
        return
    from ..services.milestone_service import recompute_milestone_progress
    changed = False
    # Lock the milestone rows (ordered for a deterministic lock order) so the
    # read-modify-write recompute can't lose an update against a concurrent
    # execution write. No-op on SQLite.
    milestones = (
        db.query(Milestone)
        .filter(Milestone.id.in_(ids))
        .order_by(Milestone.id.asc())
        .with_for_update()
        .all()
    )
    for milestone in milestones:
        changed = recompute_milestone_progress(db, milestone, commit=False) or changed
    if changed:
        safe_commit(db)


def _milestone_id_for_plan(db: Session, test_plan_id):
    if not test_plan_id:
        return None
    row = db.query(TestPlan.milestone_id).filter(TestPlan.id == test_plan_id).first()
    return row[0] if row else None


def _auto_create_defect_for_failed_result(db: Session, test_result: TestResult, result_data: dict):
    """Auto-create a defect if test result is marked as failed and no defect exists."""
    new_status = result_data.get('status')
    if not new_status:
        return

    # Normalize status to lowercase
    normalized_status = str(new_status).lower().strip()
    is_failed = normalized_status in ('fail', 'failed')

    if not is_failed:
        return

    if not test_result.executed_by:
        logger.warning("Skipping auto-defect for result %s: no executed_by to attribute", test_result.id)
        return

    # Check if a defect already exists for this test result
    existing_defect_link = db.query(TestResultDefectLink).filter(
        TestResultDefectLink.test_result_id == test_result.id
    ).first()

    if existing_defect_link:
        return  # Defect already exists for this result

    # The user already attached external evidence (a tracker URL in
    # defect_link/custom_link) — auto-creating a second, internal defect
    # would duplicate the report they deliberately linked instead.
    supplied_evidence = (
        str(result_data.get('defect_link') or getattr(test_result, 'defect_link', None) or '').strip()
        or str(result_data.get('custom_link') or getattr(test_result, 'custom_link', None) or '').strip()
    )
    if supplied_evidence:
        return

    try:
        # Get test case and test run info for context
        test_case = db.query(TestCase).filter(TestCase.id == test_result.test_case_id).first()
        test_run = db.query(TestRun).filter(TestRun.id == test_result.test_run_id).first()

        if not test_case or not test_run:
            return

        # Generate defect title and description
        case_name = test_case.title or f"Test Case {test_case.id}"
        defect_title = f"Failed: {case_name}"
        defect_description = f"Test case '{case_name}' failed in test run '{test_run.name}'.\n\nActual Result:\n{test_result.actual_result or 'No details provided'}"

        # Get project_id from test run
        project_id = test_run.project_id

        # Numbering is owned centrally by the project_seq before_insert listener
        # (services/sequence_service.py), which derives defect_id as
        # P{project_id}-DEF-{seq:03d}. Don't recompute it here: a second, manual
        # max-scan (the old full-table SELECT-all) is a divergent source of truth
        # that can disagree with the URL/badge number. We leave defect_id unset
        # and let the listener allocate it.
        #
        # MAX(project_seq)+1 can still race two concurrent failed-result inserts
        # into a unique-index (project_id, project_seq) collision — surfaced as an
        # IntegrityError on commit. Retry the whole build+commit so a fresh
        # instance re-runs allocation and picks the next free number.
        @seq_conflict_retry()
        def _insert_defect() -> Defect:
            new_defect = Defect(
                title=defect_title,
                description=defect_description,
                status=DefectStatus.OPEN,
                severity=DefectSeverity.MEDIUM,
                priority=DefectPriority.MEDIUM,
                project_id=project_id,
                test_case_id=test_case.id,
                test_run_id=test_run.id,
                reported_by=test_result.executed_by,
                actual_result=test_result.actual_result,
            )
            db.add(new_defect)
            safe_commit(db)
            db.refresh(new_defect)
            return new_defect

        new_defect = _insert_defect()

        # Create a link between the test result and the new defect
        defect_link = TestResultDefectLink(
            test_result_id=test_result.id,
            defect_id=new_defect.id,
            link_type=DefectLinkType.FOUND.value,
            result_snapshot={
                "status": test_result.status,
                "executed_by": test_result.executed_by,
                "executed_at": test_result.executed_at.isoformat() if test_result.executed_at else None,
            },
            created_by=test_result.executed_by,
        )

        db.add(defect_link)
        safe_commit(db)

    except Exception as e:
        # Log the error but don't fail the test result update
        logger.error(f"Failed to auto-create defect for failed test result {test_result.id}: {e}")


def create_test_result(
    db: Session, test_result: TestResultCreate, *, on_completed: Optional[Callable[[TestRun], None]] = None,
) -> TestResult:
    run = lock_test_run_for_results(db, test_result.test_run_id)
    test_result_data = test_result.model_dump()
    db_test_result = TestResult(**test_result_data)
    apply_test_result_execution_timing(db_test_result, test_result_data)
    db.add(db_test_result)
    commit_test_run_results(db, run, on_completed=on_completed)
    db.refresh(db_test_result)
    return db_test_result


def update_test_result(
    db: Session, test_result_id: int, test_result: TestResultUpdate,
    *, on_completed: Optional[Callable[[TestRun], None]] = None,
) -> Optional[TestResult]:
    db_test_result = db.query(TestResult).filter(TestResult.id == test_result_id).first()
    if db_test_result:
        test_result_data = test_result.model_dump(exclude_unset=True)
        # Timing-only writes (e.g. reset-time) must also lock/recompute the run,
        # otherwise run started/completed timestamps go stale.
        changes_progress = (
            'status' in test_result_data
            or test_result_data.get('execution_state') == 'running'
            or bool({'execution_started_at', 'execution_time', 'executed_at'} & test_result_data.keys())
        )
        run = lock_test_run_for_results(db, db_test_result.test_run_id) if changes_progress else None
        status = _normalize_run_status(test_result_data.get("status"))
        if status in COMPLETED_RESULT_STATUSES and "execution_state" not in test_result_data:
            if db_test_result.execution_state != "running" and db_test_result.execution_time is not None:
                test_result_data.setdefault("execution_time", db_test_result.execution_time)
            test_result_data["execution_state"] = "completed"
            test_result_data["paused_at"] = None
        for key, value in test_result_data.items():
            setattr(db_test_result, key, value)
        # Re-executing a result clears any pending retest flag, unless the
        # caller set it explicitly.
        if 'status' in test_result_data and 'retest_needed' not in test_result_data:
            db_test_result.retest_needed = False
        apply_test_result_execution_timing(db_test_result, test_result_data)
        commit_test_run_results(db, run, on_completed=on_completed)
        db.refresh(db_test_result)
        if 'status' in test_result_data:
            # Auto-create defect if test result changed to failed
            _auto_create_defect_for_failed_result(db, db_test_result, test_result_data)
    return db_test_result


def delete_test_result(
    db: Session, test_result_id: int, *, on_completed: Optional[Callable[[TestRun], None]] = None,
) -> Optional[TestResult]:
    db_test_result = db.query(TestResult).filter(TestResult.id == test_result_id).first()
    if db_test_result:
        run = lock_test_run_for_results(db, db_test_result.test_run_id)
        # TestStepResult FK has no cascade: remove step rows first or they
        # orphan (SQLite) / block the delete (MariaDB).
        db.query(TestStepResult).filter(TestStepResult.test_result_id == test_result_id).delete(
            synchronize_session=False
        )
        db.delete(db_test_result)
        commit_test_run_results(db, run, on_completed=on_completed)
    return db_test_result

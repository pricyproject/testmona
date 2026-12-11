from sqlalchemy.orm import Session, joinedload, noload, selectinload
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy import func, or_, text
from sqlalchemy.exc import IntegrityError, OperationalError
from typing import List, Optional
from datetime import datetime, timedelta, timezone
import re
from .. import schemas
from ..services.execution_timing import apply_test_result_execution_timing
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
from ..models import Project, TestSuite, TestCase, TestCaseStep, TestRun, TestResult, User, Role, CustomFieldDefinition, CustomFieldValue, CustomFieldType, JiraIntegration, JiraIssue, Requirement, Defect, TestPlan, Milestone, TraceabilityMatrix, CoverageReport, Notification, TestCaseSection, SharedStep, GlobalParameter, TestDataset, TestMindmap, ImpactAnalysis, ExecutionEnvironment, ExecutionLog, TestSchedule, ExecutionEngine, TestRunEnvironment, DefectComment, DefectAttachment, DefectHistory, DefectWorkflow, DefectTemplate, TestResultDefectLink, DefectLinkType, DefectStatus, IssueTrackerIntegration, SyncLog, KPIData, TestStepResult, ShareableReport, RootCauseAnalysis, DashboardWidget, TestCaseRevision, RequirementStatus, Priority, EntityType, TestTypeDefinition, PriorityDefinition, SharedStepTemplate, TestExecutionSettings, NotificationSettings, AutomationSettings, SystemSettings, requirement_test_case_links, requirement_test_plan_links, RequirementVersion, RequirementChatConversation, RequirementChatMessage, RequirementFolder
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

from .deletion_helpers import delete_project_dependents as _delete_project_dependents


def safe_commit(db: Session) -> bool:
    """Safely commit a transaction with rollback on error.
    Returns True if commit succeeded, False otherwise.
    """
    try:
        db.commit()
        return True
    except Exception:
        db.rollback()
        raise


def _attach_project_counts(db: Session, projects: List) -> List:
    """Attach per-project counts with 3 grouped queries total (not 3 per project)."""
    if not projects:
        return projects
    project_ids = [project.id for project in projects]
    test_case_counts = dict(
        db.query(TestSuite.project_id, func.count(TestCase.id))
        .join(TestCase, TestCase.test_suite_id == TestSuite.id)
        .filter(
            TestSuite.project_id.in_(project_ids),
            ((TestCase.is_deleted.is_(None)) | (TestCase.is_deleted.is_(False))),
        )
        .group_by(TestSuite.project_id)
        .all()
    )
    test_suite_counts = dict(
        db.query(TestSuite.project_id, func.count(TestSuite.id))
        .filter(TestSuite.project_id.in_(project_ids))
        .group_by(TestSuite.project_id)
        .all()
    )
    test_run_counts = dict(
        db.query(TestRun.project_id, func.count(TestRun.id))
        .filter(TestRun.project_id.in_(project_ids))
        .group_by(TestRun.project_id)
        .all()
    )
    for project in projects:
        # Transient (non-column) attributes consumed by the response schemas.
        project.test_cases_count = test_case_counts.get(project.id, 0)
        project.test_suites_count = test_suite_counts.get(project.id, 0)
        project.test_runs_count = test_run_counts.get(project.id, 0)
    return projects


def get_project(db: Session, project_id: int):
    project = db.query(Project).filter(Project.id == project_id).first()
    if project:
        _attach_project_counts(db, [project])
    return project


def get_projects(db: Session, skip: int = 0, limit: int = 100):
    projects = db.query(Project).offset(skip).limit(limit).all()
    return _attach_project_counts(db, projects)


def create_project(db: Session, project: ProjectCreate):
    db_project = Project(**project.model_dump())
    db.add(db_project)
    safe_commit(db)
    db.refresh(db_project)
    return db_project


def update_project(db: Session, project_id: int, project: ProjectUpdate):
    db_project = db.query(Project).filter(Project.id == project_id).first()
    if db_project:
        for key, value in project.model_dump(exclude_unset=True).items():
            setattr(db_project, key, value)
        safe_commit(db)
        db.refresh(db_project)
    return db_project


def delete_project(db: Session, project_id: int):
    db_project = db.query(Project).options(
        noload(Project.test_suites),
        noload(Project.test_runs),
        noload(Project.test_plans),
        noload(Project.milestones),
        noload(Project.requirements),
        noload(Project.defects),
        noload(Project.coverage_reports),
        noload(Project.user_assignments),
        noload(Project.owner),
        noload(Project.custom_field_definitions),
        noload(Project.jira_integrations)
    ).filter(Project.id == project_id).first()
    if db_project:
        _delete_project_dependents(db, project_id)
        
        # Finally delete the project
        db.delete(db_project)
        safe_commit(db)
    return db_project

from pydantic import AliasChoices, BaseModel, EmailStr, field_validator, HttpUrl, model_validator, Field
from typing import List, Optional, Dict, Any, Union, TYPE_CHECKING
from datetime import datetime

if TYPE_CHECKING:
    # These models live in sibling schema modules and are referenced here only as
    # string forward refs (resolved by ``schemas.py`` via ``model_rebuild`` over the
    # aggregated namespace). Importing them under TYPE_CHECKING binds the names for
    # static analysis without introducing runtime circular imports.
    from .custom_fields import CustomFieldValue
    from .defects import TestResultDefectLink, User
from ..models import Priority, Status, TestStatus, ResultStatus, Role, Permission, CustomFieldType, TestType, RecycleBinType, RequirementStatus, DefectStatus, DefectSeverity, DefectPriority, DefectLinkType, MilestoneStatus, NotificationType, StepCategory, StepComplexity, DocStatus
import re
import html

from .versioning import (
    DateValidationRules,
    NumberValidationRules,
    SelectValidationRules,
    TestCaseVersionBase,
    TestCaseVersionCreate,
    TestCaseVersionUpdate,
    TextValidationRules,
    VersionComparisonBase,
    VersionComparisonCreate,
    VersionLockBase,
    VersionLockCreate,
    VersionTagBase,
    VersionTagCreate,
)
from ..services.webhook_security import normalize_webhook_url


class ProjectBase(BaseModel):
    name: str
    description: Optional[str] = None
    status: Status = Status.ACTIVE

    @field_validator('name')
    @classmethod
    def validate_name(cls, v):
        if not v or not v.strip():
            raise ValueError('Project name cannot be empty')
        if len(v.strip()) > 100:
            raise ValueError('Project name cannot exceed 100 characters')
        return v.strip()
    
    @field_validator('description')
    @classmethod
    def validate_description(cls, v):
        if v and len(v) > 1000:
            raise ValueError('Project description cannot exceed 1000 characters')
        return v

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks.

        Unescape first so re-saving an already-stored value is idempotent
        (plain ``html.escape`` double-escapes ``&`` to ``&amp;amp;`` on every
        edit)."""
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['status']:
                    data[key] = html.escape(html.unescape(value))
        return data


class ProjectCreate(ProjectBase):
    owner_id: Optional[int] = None


class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    status: Optional[Status] = None
    owner_id: Optional[int] = None

    @field_validator('name')
    @classmethod
    def validate_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip()
        if not v:
            raise ValueError('Project name cannot be empty')
        if len(v) > 100:
            raise ValueError('Project name cannot exceed 100 characters')
        return v

    @field_validator('description')
    @classmethod
    def validate_description(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and len(v) > 1000:
            raise ValueError('Project description cannot exceed 1000 characters')
        return v

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks.

        Unescape first so re-saving an already-stored value is idempotent."""
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['status']:
                    data[key] = html.escape(html.unescape(value))
        return data


class ProjectClone(BaseModel):
    """Payload for cloning a project; all fields optional and inherited from source when omitted."""
    name: Optional[str] = None
    description: Optional[str] = None
    owner_id: Optional[int] = None

    @field_validator('name')
    @classmethod
    def validate_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip()
        if not v:
            raise ValueError('Project name cannot be empty')
        if len(v) > 100:
            raise ValueError('Project name cannot exceed 100 characters')
        return v

    @field_validator('description')
    @classmethod
    def validate_description(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and len(v) > 1000:
            raise ValueError('Project description cannot exceed 1000 characters')
        return v

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks.

        Unescape first so re-saving an already-stored value is idempotent."""
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str):
                    data[key] = html.escape(html.unescape(value))
        return data


class Project(ProjectBase):
    id: int
    owner_id: Optional[int] = None
    features: Optional[Dict[str, bool]] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    # Attached by crud.get_project / the list route; absent (null) on raw
    # create/update payloads that were not re-fetched through those paths.
    test_suites_count: Optional[int] = None
    test_cases_count: Optional[int] = None
    test_runs_count: Optional[int] = None

    class Config:
        from_attributes = True
        use_enum_values = True


class ProjectFeaturesUpdate(BaseModel):
    """Partial update of a project's feature toggles; only listed keys change."""
    features: Dict[str, bool]


class TestSuiteBase(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: Optional[str] = None
    status: Status = Status.ACTIVE

    @field_validator('name')
    @classmethod
    def validate_name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError('Name must not be blank')
        return v

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks.

        Unescape first so re-saving an already-stored value is idempotent — a
        plain ``html.escape`` compounds ``&amp;`` on every update.
        """
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['status']:
                    data[key] = html.escape(html.unescape(value))
        return data


class TestSuiteCreate(TestSuiteBase):
    project_id: int
    # Optional bulk-move of existing test cases into the new suite. Cases that don't
    # exist or live in another project are skipped rather than failing the whole create.
    test_case_ids: Optional[List[int]] = None


class TestSuiteClone(BaseModel):
    # Omit to let the API name the copy "<source> (Copy)".
    name: Optional[str] = Field(None, min_length=1, max_length=255)


class TestSuiteUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    status: Optional[Status] = None

    @field_validator('name')
    @classmethod
    def validate_name(cls, v: Optional[str]) -> str:
        if v is None:
            raise ValueError('Name must not be null')
        v = v.strip()
        if not v:
            raise ValueError('Name must not be blank')
        if len(v) > 255:
            raise ValueError('Name must not exceed 255 characters')
        return v

    @field_validator('status')
    @classmethod
    def validate_status(cls, v: Optional[Status]) -> Status:
        if v is None:
            raise ValueError('Status must not be null')
        return v

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks.

        Unescape first so re-saving an already-stored value is idempotent.
        """
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['status']:
                    data[key] = html.escape(html.unescape(value))
        return data


class TestSuite(TestSuiteBase):
    id: int
    project_seq: Optional[int] = None  # per-project sequence (URLs/badges)
    project_id: int
    created_at: datetime
    updated_at: Optional[datetime] = None
    # Populated by the routes for list/detail responses; the model attribute is set in
    # the route handler so SQLAlchemy doesn't need an additional column.
    test_case_count: int = 0
    section_count: int = 0

    class Config:
        from_attributes = True
        use_enum_values = True


# --- Normalized tags -------------------------------------------------------

class TagBase(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    color: str = Field(default="#6366F1", max_length=7)
    description: Optional[str] = None


class TagCreate(TagBase):
    project_id: Optional[int] = None


class TagUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    color: Optional[str] = Field(default=None, max_length=7)
    description: Optional[str] = None
    is_active: Optional[bool] = None


class TagMerge(BaseModel):
    target_id: int


class TagOut(BaseModel):
    id: int
    name: str
    slug: str
    color: str
    project_id: Optional[int] = None

    class Config:
        from_attributes = True


class TagWithUsage(TagOut):
    usage_count: int = 0
    description: Optional[str] = None
    is_active: Optional[bool] = True


class TestCaseBase(BaseModel):
    title: str
    description: Optional[str] = None
    test_type: str = "manual"
    preconditions: Optional[str] = None
    steps: Optional[str] = None  # Legacy simple text field - kept for backward compatibility
    expected_result: Optional[str] = None
    priority: str = "medium"
    status: str = "active"
    reference: Optional[str] = None  # Reference field for requirements, JIRA tickets, etc.
    # Input: a list of tag names (the API resolves/creates Tag rows per project).
    # Response schemas below override this to a list of TagOut objects.
    tags: Optional[List[str]] = None
    section_id: Optional[int] = None
    order_index: Optional[int] = 0
    is_multistep: Optional[bool] = False  # Flag to indicate multistep format
    dataset_id: Optional[int] = None  # Reusable data set this case iterates over during a run

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks"""
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['test_type', 'priority', 'status']:
                    data[key] = html.escape(value)
        return data

    @field_validator('tags', mode='before')
    @classmethod
    def coerce_tags(cls, v):
        if isinstance(v, str):
            return [tag.strip() for tag in v.split(',') if tag.strip()]
        return v


def _validate_case_title(value: Optional[str]) -> str:
    if value is None or not html.unescape(value).strip():
        raise ValueError("Title must not be blank")
    return value.strip()


class TestCaseCreate(TestCaseBase):
    title: str = Field(min_length=1, max_length=255)
    reference: Optional[str] = Field(default=None, max_length=255)
    test_suite_id: int = Field(gt=0)
    test_steps: Optional[List['TestCaseStepCreate']] = None  # Multi-step support; test_case_id is assigned by the API

    validate_title = field_validator("title")(_validate_case_title)


class TestCaseReorder(BaseModel):
    test_case_id: int = Field(gt=0)
    target_id: int = Field(gt=0)
    after: bool


class TestCaseUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=255)
    description: Optional[str] = None
    test_type: Optional[str] = None
    preconditions: Optional[str] = None
    steps: Optional[str] = None  # Legacy simple text field - kept for backward compatibility
    expected_result: Optional[str] = None  # Legacy simple text field - kept for backward compatibility
    priority: Optional[str] = None
    status: Optional[str] = None
    reference: Optional[str] = Field(default=None, max_length=255)
    tags: Optional[List[str]] = None  # Tag names; null = leave unchanged, [] = clear
    section_id: Optional[int] = None
    test_suite_id: Optional[int] = Field(default=None, gt=0)
    order_index: Optional[int] = None
    is_multistep: Optional[bool] = None  # Flag to indicate multistep format
    dataset_id: Optional[int] = None  # Reusable data set this case iterates over (null detaches)

    validate_title = field_validator("title")(_validate_case_title)

    @field_validator("test_suite_id")
    @classmethod
    def validate_suite(cls, value: Optional[int]) -> int:
        if value is None:
            raise ValueError("Test suite must not be null")
        return value

    @field_validator('tags', mode='before')
    @classmethod
    def coerce_tags(cls, v):
        if isinstance(v, str):
            return [tag.strip() for tag in v.split(',') if tag.strip()]
        return v

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks.

        Unescape before escaping so re-saving an already-stored value is
        idempotent -- a plain ``html.escape`` would compound ``&lt;`` into
        ``&amp;lt;`` on every update, progressively corrupting the text.
        """
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['test_type', 'priority', 'status']:
                    data[key] = html.escape(html.unescape(value))
        return data


class TestCaseFieldInput(BaseModel):
    custom_fields: Optional[Dict[int, Optional[str]]] = Field(
        default=None,
        exclude=True,
        description="Values keyed by test-case field definition ID. On create, omitted keys use defaults. "
                    "On edit, omitted keys stay unchanged. Null clears an optional field. "
                    "Omit the map for legacy clients that manage fields separately.",
    )


class TestCaseFormCreate(TestCaseCreate, TestCaseFieldInput):
    """Create the case and its supplied custom fields in one transaction."""


class TestCaseFormUpdate(TestCaseUpdate, TestCaseFieldInput):
    """Apply case edits and custom field changes in one transaction."""


class TestCase(TestCaseBase):
    id: int
    project_seq: Optional[int] = None  # per-project sequence (URLs/badges)
    test_suite_id: int
    created_by: Optional[int] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    tags: List[TagOut] = []  # response: full tag objects (overrides the input List[str])

    class Config:
        from_attributes = True


class TestCaseKeyResolveRequest(BaseModel):
    """CI preflight: resolve short keys / automation keys to test cases.

    Each key is a short key (``TC-007`` or project-scoped ``P<project>-TC-007``),
    an automation (``external_key`` custom-field) value, or a reference token.
    """

    keys: List[str] = Field(min_length=1, max_length=1000)


class TestCaseKeyResolveResult(BaseModel):
    """Outcome for one input key; ``status`` is resolved/missing/ambiguous/invalid/deleted."""

    key: str
    status: str
    reason: Optional[str] = None
    matched_by: Optional[str] = None  # tc_key | automation_key | reference
    test_case_id: Optional[int] = None  # global id, as the run-creation API expects
    project_seq: Optional[int] = None
    test_case_key: Optional[str] = None  # canonical scoped key, e.g. P2-TC-007
    title: Optional[str] = None
    test_case_status: Optional[str] = None


class TestCaseKeyResolveResponse(BaseModel):
    project_id: int
    total: int
    resolved: int
    missing: int
    ambiguous: int
    invalid: int
    deleted: int
    archived: int  # subset of resolved whose status is not active
    resolved_test_case_ids: List[int] = []  # de-duplicated, ready for POST /test-runs
    active_test_case_ids: List[int] = []
    results: List[TestCaseKeyResolveResult] = []


# Test Case Step Schemas
class TestCaseStepBase(BaseModel):
    step_number: int
    action: str
    expected_result: str
    step_type: str = "manual"  # manual, automated, verification
    data: Optional[Dict[str, Any]] = None
    order_index: Optional[int] = 0


class TestCaseStepCreate(TestCaseStepBase):
    test_case_id: Optional[int] = None


class TestCaseStepUpdate(BaseModel):
    step_number: Optional[int] = None
    action: Optional[str] = None
    expected_result: Optional[str] = None
    step_type: Optional[str] = None
    data: Optional[Dict[str, Any]] = None
    order_index: Optional[int] = None


class TestCaseStep(TestCaseStepBase):
    id: int
    test_case_id: int
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


# Enhanced TestCase response with nested relationships
class TestSuiteNested(BaseModel):
    id: int
    name: str
    project_id: int
    project: Optional['Project'] = None
    
    class Config:
        from_attributes = True


class TestCaseSectionNested(BaseModel):
    id: int
    name: str
    
    class Config:
        from_attributes = True


class TestCaseLinkedRequirement(BaseModel):
    id: int
    # Per-project sequence: project-first requirement URLs are keyed on this, so
    # without it a linked-requirement link has to guess with the global id and
    # opens whichever requirement owns that number in the project.
    project_seq: Optional[int] = None
    requirement_id: str
    title: str
    status: str
    priority: str
    description: Optional[str] = None
    acceptance_criteria: Optional[str] = None

    class Config:
        from_attributes = True
        use_enum_values = True


class TestCaseWithRelations(TestCaseBase):
    id: int
    project_seq: Optional[int] = None  # per-project sequence (URLs/badges)
    project_id: Optional[int] = None  # denormalised from the suite
    test_suite_id: int
    created_by: Optional[int] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    tags: List[TagOut] = []  # response: full tag objects (overrides the input List[str])
    test_suite: Optional[TestSuiteNested] = None
    section: Optional[TestCaseSectionNested] = None
    test_steps: List[TestCaseStep] = []
    custom_field_values: List['CustomFieldValue'] = []
    creator: Optional['User'] = None
    linked_requirements: List[TestCaseLinkedRequirement] = Field(default_factory=list)
    # Per-request capability flags for the current user (Doc Hub pattern); the
    # frontend gates Edit/Delete controls on these. Populated by the read route.
    can_edit: Optional[bool] = None
    can_delete: Optional[bool] = None

    class Config:
        from_attributes = True


class TestRunBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    description: Optional[str] = None
    # environment: Optional[str] = None  # Temporarily disabled
    status: str = "pending"
    test_plan_id: Optional[int] = Field(None, ge=1)
    milestone_id: Optional[int] = Field(None, ge=1)
    schedule_id: Optional[int] = Field(None, ge=1)
    environment_id: Optional[int] = Field(None, ge=1)
    assigned_to: Optional[int] = Field(None, ge=1)
    priority: Optional[str] = "medium"
    estimated_duration: Optional[int] = Field(None, ge=0)

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, v: object) -> object:
        return v.strip() if isinstance(v, str) else v

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: str) -> str:
        allowed = {"pending", "running", "in_progress", "passed", "failed", "skipped", "blocked", "completed"}
        normalized = str(v or "").strip().lower()
        if normalized not in allowed:
            raise ValueError("Unsupported test run status")
        return normalized

    @field_validator("priority")
    @classmethod
    def validate_priority(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        normalized = str(v).strip().lower()
        if normalized not in {"low", "medium", "high", "critical"}:
            raise ValueError("Unsupported priority")
        return normalized


class TestRunCreate(TestRunBase):
    project_id: int = Field(..., ge=1)
    # Optional execution scope to snapshot atomically with the run. When given,
    # the API seeds one not-started result per case, so a run started from a
    # plan carries the plan's requirement-linked cases from the first moment.
    test_case_ids: Optional[List[int]] = Field(default=None, max_length=5000)

    @field_validator("test_case_ids")
    @classmethod
    def validate_test_case_ids(cls, v: Optional[List[int]]) -> Optional[List[int]]:
        if v is None:
            return v
        if any(test_case_id <= 0 for test_case_id in v):
            raise ValueError("test_case_ids must contain positive integers")
        return v


class TestRunUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    description: Optional[str] = None
    # environment: Optional[str] = None  # Temporarily disabled
    status: Optional[str] = None
    test_plan_id: Optional[int] = Field(None, ge=1)
    milestone_id: Optional[int] = Field(None, ge=1)
    schedule_id: Optional[int] = Field(None, ge=1)
    environment_id: Optional[int] = Field(None, ge=1)
    assigned_to: Optional[int] = Field(None, ge=1)
    priority: Optional[str] = None
    estimated_duration: Optional[int] = Field(None, ge=0)
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, v: object) -> object:
        return v.strip() if isinstance(v, str) else v

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: Optional[str]) -> Optional[str]:
        return TestRunBase.validate_status(v) if v is not None else v

    @field_validator("priority")
    @classmethod
    def validate_priority(cls, v: Optional[str]) -> Optional[str]:
        return TestRunBase.validate_priority(v)

    @model_validator(mode="after")
    def validate_completed_after_started(self) -> "TestRunUpdate":
        if self.started_at is not None and self.completed_at is not None:
            started = self.started_at if self.started_at.tzinfo else self.started_at.replace(tzinfo=None)
            completed = self.completed_at if self.completed_at.tzinfo else self.completed_at.replace(tzinfo=None)
            # Normalize aware/naive mixes by comparing wall-clock when only one is aware.
            if (started.tzinfo is None) != (completed.tzinfo is None):
                started = started.replace(tzinfo=None)
                completed = completed.replace(tzinfo=None)
            if completed < started:
                raise ValueError("completed_at must not be before started_at")
        return self


class TestRunAssign(BaseModel):
    assigned_to: Optional[int] = Field(None, ge=1)


class TestRun(TestRunBase):
    id: int
    project_seq: Optional[int] = None  # per-project sequence (URLs/badges)
    project_id: int
    test_plan_id: Optional[int] = None
    matrix_run_id: Optional[int] = None
    milestone_id: Optional[int] = None
    environment_id: Optional[int] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    assigned_to: Optional[int] = None
    assignee: Optional['User'] = None
    priority: Optional[str] = "medium"
    estimated_duration: Optional[int] = None
    total_tests: int = 0
    executed_tests: int = 0
    not_started_tests: int = 0
    passed_tests: int = 0
    failed_tests: int = 0
    blocked_tests: int = 0
    skipped_tests: int = 0
    progress_percent: int = 0
    # environment: Optional[str] = None  # Temporarily disabled

    class Config:
        from_attributes = True
        use_enum_values = True


class MatrixRunCreate(BaseModel):
    """Create one test run per environment, all seeded with the same cases."""
    project_id: int = Field(..., ge=1)
    name: str = Field(..., min_length=1, max_length=255)
    description: Optional[str] = None
    environment_ids: List[int] = Field(..., min_length=1, max_length=5000)
    test_case_ids: List[int] = Field(..., min_length=1, max_length=5000)
    test_plan_id: Optional[int] = Field(None, ge=1)
    milestone_id: Optional[int] = Field(None, ge=1)
    assigned_to: Optional[int] = Field(None, ge=1)
    priority: Optional[str] = "medium"
    estimated_duration: Optional[int] = Field(None, ge=0)

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, v: object) -> object:
        return v.strip() if isinstance(v, str) else v

    @field_validator("environment_ids", "test_case_ids")
    @classmethod
    def validate_positive_ids(cls, v: List[int]) -> List[int]:
        if any(item <= 0 for item in v):
            raise ValueError("IDs must contain positive integers")
        return v

    @field_validator("priority")
    @classmethod
    def validate_priority(cls, v: Optional[str]) -> Optional[str]:
        return TestRunBase.validate_priority(v)


class MatrixRunEnvironmentColumn(BaseModel):
    """One pivot column: the child run executing the matrix on one environment."""
    test_run_id: int
    test_run_seq: Optional[int] = None
    environment_id: Optional[int] = None
    environment_name: str
    status: str
    total_tests: int = 0
    executed_tests: int = 0
    passed_tests: int = 0
    failed_tests: int = 0
    blocked_tests: int = 0
    skipped_tests: int = 0
    not_started_tests: int = 0
    progress_percent: int = 0


class MatrixRun(BaseModel):
    id: int
    project_id: int
    project_seq: Optional[int] = None
    name: str
    description: Optional[str] = None
    created_by: Optional[int] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    status: str = "pending"
    case_count: int = 0
    progress_percent: int = 0
    environments: List[MatrixRunEnvironmentColumn] = []

    class Config:
        from_attributes = True


class MatrixRunCell(BaseModel):
    """Latest outcome of one case on one environment's run."""
    test_result_id: Optional[int] = None
    status: str = "not_started"


class MatrixRunRow(BaseModel):
    test_case_id: int
    test_case_seq: Optional[int] = None
    title: str
    priority: Optional[str] = None
    # Keyed by str(test_run_id) — JSON object keys are strings.
    results: Dict[str, MatrixRunCell] = {}


class MatrixRunDetail(MatrixRun):
    rows: List[MatrixRunRow] = []


class TestSuiteRunCreate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    description: Optional[str] = None
    priority: Optional[str] = "medium"
    assigned_to: Optional[int] = Field(None, ge=1)
    estimated_duration: Optional[int] = Field(None, ge=0)
    # Optional scope: a section (plus descendants) or fully unsectioned cases.
    section_id: Optional[int] = Field(None, ge=1)
    unsectioned: bool = False

    @model_validator(mode="after")
    def validate_scope(self):
        if self.section_id is not None and self.unsectioned:
            raise ValueError("section_id and unsectioned cannot be combined")
        return self

    @field_validator("name", mode="before")
    @classmethod
    def strip_name(cls, v: object) -> object:
        return v.strip() if isinstance(v, str) else v

    @field_validator("priority")
    @classmethod
    def validate_priority(cls, v: Optional[str]) -> Optional[str]:
        return TestRunBase.validate_priority(v)


class TestSuiteRun(TestRun):
    test_results: List['TestResult'] = []


class TestResultBase(BaseModel):
    status: str
    actual_result: Optional[str] = None
    comments: Optional[str] = None
    logs: Optional[str] = Field(None, description="Execution log text attached to the result")
    execution_time: Optional[float] = Field(None, ge=0, description="Elapsed execution time in seconds")
    execution_started_at: Optional[datetime] = None
    executed_by: Optional[int] = None
    # New fields for pause/resume functionality
    execution_state: Optional[str] = Field(None, description="Execution state: idle, running, paused, completed")
    paused_at: Optional[datetime] = None
    total_paused_time: Optional[float] = Field(0.0, description="Total time spent in paused state (seconds)")
    manual_time_adjustment: Optional[float] = Field(0.0, description="Manual time adjustments (seconds)")
    # Failure context for failed/blocked executions
    defect_link: Optional[str] = Field(None, max_length=500, description="URL to a defect in an external tracker")
    custom_link: Optional[str] = Field(None, max_length=500, description="Free-form reference URL")
    blocker_reason: Optional[str] = Field(
        None, max_length=50,
        description="Why a blocked execution couldn't be completed (environment, test_data, dependency, access, awaiting_fix, other)",
    )
    retest_needed: Optional[bool] = Field(None, description="Set when a linked defect is resolved or reopened")
    iteration_results: Optional[List[Dict[str, Any]]] = Field(
        None, description="Per-iteration outcomes for data-driven cases: [{row_index, values, status, ...}]"
    )


class TestResultCreate(TestResultBase):
    test_case_id: int
    test_run_id: int


class TestResultUpdate(BaseModel):
    status: Optional[str] = None
    actual_result: Optional[str] = None
    comments: Optional[str] = None
    logs: Optional[str] = Field(None, description="Execution log text attached to the result")
    execution_time: Optional[float] = Field(None, ge=0, description="Elapsed execution time in seconds")
    execution_started_at: Optional[datetime] = None
    executed_by: Optional[int] = None
    # New fields for pause/resume functionality
    execution_state: Optional[str] = Field(None, description="Execution state: idle, running, paused, completed")
    paused_at: Optional[datetime] = None
    total_paused_time: Optional[float] = Field(None, ge=0, description="Total time spent in paused state (seconds)")
    manual_time_adjustment: Optional[float] = Field(None, description="Manual time adjustments (seconds)")
    # Failure context for failed/blocked executions
    defect_link: Optional[str] = Field(None, max_length=500, description="URL to a defect in an external tracker")
    custom_link: Optional[str] = Field(None, max_length=500, description="Free-form reference URL")
    blocker_reason: Optional[str] = Field(
        None, max_length=50,
        description="Why a blocked execution couldn't be completed (environment, test_data, dependency, access, awaiting_fix, other)",
    )
    retest_needed: Optional[bool] = Field(None, description="Set when a linked defect is resolved or reopened")
    iteration_results: Optional[List[Dict[str, Any]]] = Field(
        None, description="Per-iteration outcomes for data-driven cases: [{row_index, values, status, ...}]"
    )


class TestResult(TestResultBase):
    id: int
    test_case_id: int
    test_run_id: int
    executed_at: datetime
    created_at: datetime
    updated_at: Optional[datetime] = None
    # Include new fields in response
    execution_state: Optional[str] = None
    paused_at: Optional[datetime] = None
    total_paused_time: Optional[float] = 0.0
    manual_time_adjustment: Optional[float] = 0.0

    class Config:
        from_attributes = True
        use_enum_values = True


class TestResultWithDetails(TestResultBase):
    id: int
    test_case_id: int
    test_run_id: int
    executed_at: datetime
    created_at: datetime
    updated_at: Optional[datetime] = None
    test_case: Optional['TestCaseWithRelations'] = None
    executor: Optional['User'] = None
    # Include new fields in detailed response
    execution_state: Optional[str] = None
    paused_at: Optional[datetime] = None
    total_paused_time: Optional[float] = 0.0
    manual_time_adjustment: Optional[float] = 0.0
    defect_links: List['TestResultDefectLink'] = []

    class Config:
        from_attributes = True
        use_enum_values = True


class UserBase(BaseModel):
    username: str
    email: EmailStr
    full_name: Optional[str] = None
    bio: Optional[str] = None
    location: Optional[str] = None
    website: Optional[str] = None
    company: Optional[str] = None
    role: Role = Role.TESTER
    is_active: bool = True
    force_password_change: bool = False
    two_factor_enabled: bool = False
    session_version: int = 0
    notifications_muted_until: Optional[datetime] = None
    do_not_disturb: bool = False
    notification_sound_enabled: bool = True

    @field_validator('role', mode='before')
    @classmethod
    def normalize_role_value(cls, value: Any) -> str:
        from ..rbac import role_value
        return role_value(value)

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks"""
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['role', 'email', 'website', 'password']:
                    data[key] = html.escape(value)
        return data


class UserCreate(UserBase):
    password: str


class FirstAdminSetup(BaseModel):
    """Payload for the token-gated first-run admin creation endpoint.

    Deliberately minimal — role/superuser/active are decided server-side, never
    accepted from the caller (no mass-assignment).
    """
    username: str
    email: EmailStr
    full_name: Optional[str] = None
    password: str
    setup_token: str


class UserUpdate(BaseModel):
    username: Optional[str] = None
    email: Optional[EmailStr] = None
    full_name: Optional[str] = None
    role: Optional[Role] = None
    is_active: Optional[bool] = None
    force_password_change: Optional[bool] = None
    password: Optional[str] = None
    bio: Optional[str] = None
    location: Optional[str] = None
    website: Optional[str] = None
    company: Optional[str] = None

    @field_validator('role', mode='before')
    @classmethod
    def normalize_role_value(cls, value: Any) -> Optional[str]:
        if value is None:
            return value
        from ..rbac import role_value
        return role_value(value)

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks"""
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['role', 'email', 'website', 'password']:
                    data[key] = html.escape(value)
        return data


class UserProfileUpdate(BaseModel):
    username: Optional[str] = None
    email: Optional[EmailStr] = None
    full_name: Optional[str] = None
    bio: Optional[str] = None
    location: Optional[str] = None
    website: Optional[str] = None
    company: Optional[str] = None

    @model_validator(mode='before')
    @classmethod
    def sanitize_html(cls, data):
        """Sanitize HTML in string fields to prevent XSS attacks"""
        if isinstance(data, dict):
            for key, value in data.items():
                if isinstance(value, str) and key not in ['email', 'website']:
                    data[key] = html.escape(value)
        return data

    @field_validator('username')
    @classmethod
    def validate_username(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip()
        if len(v) < 3:
            raise ValueError('Username must be at least 3 characters')
        if len(v) > 30:
            raise ValueError('Username must not exceed 30 characters')
        # Check allowed characters (alphanumeric, underscores, hyphens)
        if not re.match(r'^[a-zA-Z0-9_-]+$', v):
            raise ValueError('Username can only contain letters, numbers, underscores, and hyphens')
        # Check reserved words
        reserved_words = [
            'admin', 'administrator', 'root', 'system', 'api', 'www', 'mail',
            'ftp', 'localhost', 'test', 'demo', 'guest', 'user', 'users',
            'support', 'help', 'info', 'contact', 'sales', 'marketing',
            'billing', 'account', 'accounts', 'login', 'logout', 'register',
            'signup', 'signin', 'auth', 'authentication', 'password', 'reset',
            'verify', 'confirm', 'settings', 'profile', 'dashboard', 'home',
            'about', 'terms', 'privacy', 'legal', 'copyright', 'license'
        ]
        if v.lower() in reserved_words:
            raise ValueError('This username is reserved and cannot be used')
        if any(v.lower().startswith(reserved + '-') for reserved in reserved_words):
            raise ValueError('Username cannot start with a reserved word')
        return v.strip()
    
    @field_validator('email')
    @classmethod
    def validate_email(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip().lower()
        if len(v) > 255:
            raise ValueError('Email must not exceed 255 characters')
        return v
    
    @field_validator('full_name')
    @classmethod
    def validate_full_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        if len(v) > 100:
            raise ValueError('Full name must not exceed 100 characters')
        return v.strip()
    
    @field_validator('bio')
    @classmethod
    def validate_bio(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        if len(v) > 500:
            raise ValueError('Bio must not exceed 500 characters')
        return v.strip()
    
    @field_validator('location')
    @classmethod
    def validate_location(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip()
        if len(v) > 100:
            raise ValueError('Location must not exceed 100 characters')
        if v and not re.match(r"^[\w\s,.\-'،؛]+$", v, re.UNICODE):
            raise ValueError('Location contains invalid characters')
        return v
    
    @field_validator('website')
    @classmethod
    def validate_website(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip()
        if v == '':
            return v
        if len(v) > 255:
            raise ValueError('Website must not exceed 255 characters')
        # Validate URL format
        try:
            from urllib.parse import urlparse
            result = urlparse(v)
            if not all([result.scheme, result.netloc]):
                raise ValueError('Invalid URL format')
            if result.scheme not in ['http', 'https']:
                raise ValueError('Website must use HTTP or HTTPS protocol')
        except Exception:
            raise ValueError('Invalid URL format')
        return v.strip()
    
    @field_validator('company')
    @classmethod
    def validate_company(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        v = v.strip()
        if len(v) > 100:
            raise ValueError('Company must not exceed 100 characters')
        if v and not re.match(r"^[\w\s\-'.,&()]+$", v, re.UNICODE):
            raise ValueError('Company name contains invalid characters')
        return v


# NOTE: The public ``User`` response schema is defined later in this module
# (the standalone version with a ``role`` normalizer). An earlier duplicate
# ``User(UserBase)`` used to live here and was silently shadowed by it; it has
# been removed so ``schemas.User`` no longer depends on definition order.


# User Invitation Schemas
class UserInvitationBase(BaseModel):
    email: EmailStr
    role: str = Role.TESTER.value
    project_ids: Optional[List[int]] = Field(default_factory=list, json_schema_extra={"default": []})

    @field_validator('role')
    @classmethod
    def validate_role(cls, value: str) -> str:
        from ..rbac import role_value
        return role_value(value)


class UserInvitationCreate(UserInvitationBase):
    pass


class UserInvitation(UserInvitationBase):
    id: int
    token: str
    invited_by: int
    expires_at: datetime
    accepted_at: Optional[datetime] = None
    is_used: bool
    created_at: datetime

    @field_validator('project_ids', mode='before')
    @classmethod
    def deserialize_project_ids(cls, value: Any) -> List[int]:
        if value in (None, ''):
            return []
        if isinstance(value, str):
            return [int(project_id.strip()) for project_id in value.split(',') if project_id.strip()]
        return value

    class Config:
        from_attributes = True


class UserInvitationPublic(UserInvitationBase):
    id: int
    invited_by: int
    expires_at: datetime
    accepted_at: Optional[datetime] = None
    is_used: bool
    created_at: datetime

    @field_validator('project_ids', mode='before')
    @classmethod
    def deserialize_project_ids(cls, value: Any) -> List[int]:
        if value in (None, ''):
            return []
        if isinstance(value, str):
            return [int(project_id.strip()) for project_id in value.split(',') if project_id.strip()]
        return value

    class Config:
        from_attributes = True


class UserInvitationCreated(UserInvitationPublic):
    """Create-invitation response.

    Carries the single-use ``token`` so the inviting admin can actually deliver
    it — nothing emails it (SMTP is optional). ``UserInvitationPublic`` omits the
    token on purpose, because it is also the payload of ``GET /invitations`` where
    listing every live token would hand out access to every pending invite.
    """

    token: str


class UserInvitationAccept(BaseModel):
    token: str
    username: str
    password: str
    full_name: Optional[str] = None


class ProjectAssignmentBase(BaseModel):
    user_id: int
    project_id: int
    role: Role = Role.TESTER

    @field_validator('role', mode='before')
    @classmethod
    def normalize_role_value(cls, value: Any) -> str:
        from ..rbac import role_value
        return role_value(value)


class ProjectAssignmentCreate(ProjectAssignmentBase):
    assigned_by: Optional[int] = None


class ProjectAssignment(ProjectAssignmentBase):
    id: int
    assigned_at: datetime
    assigned_by: Optional[int] = None

    class Config:
        from_attributes = True


class ProjectAssignmentUpdate(BaseModel):
    user_id: Optional[int] = None
    project_id: Optional[int] = None
    role: Optional[Role] = None

    @field_validator('role', mode='before')
    @classmethod
    def normalize_role_value(cls, value: Any) -> Optional[str]:
        if value is None:
            return value
        from ..rbac import role_value
        return role_value(value)


class ProjectMember(BaseModel):
    """Flattened member view for the per-project roles UI."""
    assignment_id: Optional[int] = None  # None for the implicit owner row
    user_id: int
    project_id: int
    username: str
    email: Optional[str] = None
    full_name: Optional[str] = None
    role: Role
    is_owner: bool = False
    assigned_at: Optional[datetime] = None
    assigned_by: Optional[int] = None

    class Config:
        from_attributes = True
        use_enum_values = True


# NOTE: The TestSchedule* schemas are defined later in this module (the set
# matching the TestSchedule DB model: schedule_type/schedule_config/project_id).
# An earlier, model-mismatched duplicate set used to live here and was silently
# shadowed by the later one; it has been removed to avoid definition-order bugs.


class TestExecutionBase(BaseModel):
    test_case_id: int
    test_run_id: int
    executor_id: int
    status: TestStatus = TestStatus.PENDING
    step_results: Optional[str] = None
    screenshots: Optional[str] = None
    logs: Optional[str] = None


class TestExecutionCreate(TestExecutionBase):
    pass


class TestExecutionUpdate(BaseModel):
    status: Optional[TestStatus] = None
    step_results: Optional[str] = None
    screenshots: Optional[str] = None
    logs: Optional[str] = None
    completed_at: Optional[datetime] = None


class TestExecution(TestExecutionBase):
    id: int
    started_at: datetime
    completed_at: Optional[datetime] = None
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class LoginRequest(BaseModel):
    username_or_email: str = Field(
        ...,
        validation_alias=AliasChoices("username_or_email", "username"),
        description="Username or email address used to sign in",
    )
    password: str
    two_factor_code: Optional[str] = None


class Token(BaseModel):
    access_token: Optional[str] = None
    refresh_token: Optional[str] = None
    token_type: str
    requires_2fa: bool = False
    force_password_change: bool = False


class TwoFactorSetupResponse(BaseModel):
    secret: str
    provisioning_uri: str


class TwoFactorEnableRequest(BaseModel):
    current_password: str
    code: str


class TwoFactorEnableResponse(BaseModel):
    enabled: bool
    recovery_codes: List[str]


class TwoFactorDisableRequest(BaseModel):
    current_password: str
    code: str


class TwoFactorRecoveryCodesRequest(BaseModel):
    current_password: str
    code: str


class TwoFactorRecoveryCodesResponse(BaseModel):
    recovery_codes: List[str]


class AdminTwoFactorResetResponse(BaseModel):
    enabled: bool
    user_id: int


class TwoFactorStatus(BaseModel):
    enabled: bool


class TokenData(BaseModel):
    username: Optional[str] = None


class TestRunWithResults(TestRun):
    test_results: List[TestResult] = []


class TestCaseWithSuite(TestCase):
    test_suite: TestSuite


class TestSuiteWithCases(TestSuite):
    test_cases: List[TestCase] = []


class ProjectWithSuites(Project):
    test_suites: List[TestSuite] = []


class TestRunStatistics(BaseModel):
    total_tests: int
    passed: int
    failed: int
    skipped: int
    blocked: int
    pass_rate: float
    execution_time: Optional[float] = None


class MessageResponse(BaseModel):
    message: str


class CountResponse(BaseModel):
    count: int


class ExecutionHistoryItem(BaseModel):
    id: int
    test_run_id: Optional[int] = None
    test_run_project_seq: Optional[int] = None  # per-project sequence (URLs/badges)
    test_run_name: Optional[str] = None
    test_run_status: Optional[str] = None
    test_run_priority: Optional[str] = None
    test_run_created_at: Optional[datetime] = None
    test_run_started_at: Optional[datetime] = None
    test_run_completed_at: Optional[datetime] = None
    project_id: Optional[int] = None
    project_name: Optional[str] = None
    status: Optional[str] = None
    executed_by: Optional[str] = None
    executed_by_full_name: Optional[str] = None
    executed_by_email: Optional[str] = None
    executed_by_id: Optional[int] = None
    executor_source: Optional[str] = None
    executed_at: Optional[datetime] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    comments: Optional[str] = None
    actual_result: Optional[str] = None
    execution_started_at: Optional[datetime] = None
    execution_time: Optional[float] = None

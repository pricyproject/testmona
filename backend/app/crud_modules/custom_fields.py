from sqlalchemy.orm import Session, joinedload, noload, selectinload
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy import func, or_, text
from sqlalchemy.exc import IntegrityError, OperationalError
from typing import List, Optional
from datetime import datetime, timedelta, timezone
import json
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

from .projects import *
from .test_management import *
from .users import *
import logging

logger = logging.getLogger(__name__)

def get_custom_field_definition(db: Session, field_id: int):
    return db.query(CustomFieldDefinition).filter(CustomFieldDefinition.id == field_id).first()


def get_custom_field_definitions(db: Session, project_id: int, skip: int = 0, limit: int = 100):
    return (
        db.query(CustomFieldDefinition)
        .filter(CustomFieldDefinition.project_id == project_id)
        .order_by(CustomFieldDefinition.id)
        .offset(skip)
        .limit(limit)
        .all()
    )


def _assert_definition_unique(
    db: Session,
    project_id: int,
    name: str,
    slug: Optional[str],
    exclude_id: Optional[int] = None,
) -> None:
    """Reject a duplicate field name or slug inside the same project.

    Comparisons run in SQL (func.lower on trimmed values is approximated by
    lower() alone; names/slugs are stored trimmed by the schema validators),
    so a write does not load every definition in the project.
    """
    from sqlalchemy import func as _func
    lowered_name = (name or "").strip().lower()
    lowered_slug = (slug or "").strip().lower()
    query = db.query(CustomFieldDefinition).filter(CustomFieldDefinition.project_id == project_id)
    if exclude_id is not None:
        query = query.filter(CustomFieldDefinition.id != exclude_id)
    if lowered_name and query.filter(_func.lower(CustomFieldDefinition.name) == lowered_name).first():
        raise ValueError(f"A custom field named '{name}' already exists in this project")
    if lowered_slug and query.filter(_func.lower(CustomFieldDefinition.slug) == lowered_slug).first():
        raise ValueError(f"A custom field with slug '{slug}' already exists in this project")


def create_custom_field_definition(db: Session, field: CustomFieldDefinitionCreate, user_id: Optional[int] = None):
    field_dict = field.model_dump()

    # Generate slug if not provided
    if not field_dict.get('slug'):
        import re
        slug = field_dict['name'].lower()
        slug = re.sub(r'[^a-z0-9]+', '_', slug)
        slug = slug.strip('_') or 'field'
        field_dict['slug'] = slug

    _assert_definition_unique(db, field_dict['project_id'], field_dict['name'], field_dict.get('slug'))

    db_field = CustomFieldDefinition(**field_dict)
    # A default that would fail its own rules would break every new entity.
    if db_field.default_value is not None:
        error = validate_custom_field_value(db_field.default_value, db_field)
        if error:
            raise ValueError(error)
    db.add(db_field)
    safe_commit(db)
    db.refresh(db_field)
    
    # Create audit trail
    try:
        from ..services.audit_service import get_audit_service
        from ..schemas_audit import AuditTrailCreate
        audit_service = get_audit_service(db)
        audit_data = AuditTrailCreate(
            user_id=user_id,
            action="create",
            entity_type=EntityType.CUSTOM_FIELD,
            entity_id=db_field.id,
            project_id=db_field.project_id,
            description=f"Created custom field definition '{db_field.name}' in project {db_field.project_id}",
            ip_address=None,
            user_agent=None
        )
        audit_service.create_audit_trail(audit_data)
    except Exception as e:
        logger.warning(f"Failed to create audit trail for custom field definition: {e}")
    
    return db_field


def update_custom_field_definition(db: Session, field_id: int, field: CustomFieldDefinitionUpdate, user_id: Optional[int] = None):
    db_field = db.query(CustomFieldDefinition).filter(CustomFieldDefinition.id == field_id).first()
    if db_field:
        update_data = field.model_dump(exclude_unset=True)

        # Re-validate the *merged* state: a partial payload may carry rules or
        # options without a field_type, which the schema cannot check on its own.
        merged_type = update_data.get('field_type', db_field.field_type)
        merged_rules = update_data.get('validation_rules', db_field.validation_rules)
        # Only normalize when options were actually sent: re-normalizing stored
        # legacy options on unrelated updates could reject edits that don't
        # touch options at all.
        if 'options' in update_data:
            merged_options = schemas.normalize_options(merged_type, update_data.get('options'))
        else:
            merged_options = db_field.options
        if merged_type in (CustomFieldType.SELECT, CustomFieldType.MULTISELECT) and not merged_options:
            raise ValueError(f"options are required for {merged_type.value} fields")
        schemas.validate_rules_for_field_type(merged_type, merged_rules)

        new_name = update_data.get('name', db_field.name)
        new_slug = update_data.get('slug', db_field.slug)
        _assert_definition_unique(db, db_field.project_id, new_name, new_slug, exclude_id=field_id)

        # The slug is an external identifier (import mappings, URLs) — a rename
        # must not silently repoint it.
        if (
            'slug' in update_data and update_data['slug'] and db_field.slug
            and update_data['slug'].strip().lower() != db_field.slug.strip().lower()
        ):
            raise ValueError("Slug cannot be changed once set; it is used by import mappings and external references")

        # Check if is_required is being changed from False to True, evaluated
        # against the entity types in this same update (merged state).
        if 'is_required' in update_data and update_data['is_required'] == True and db_field.is_required == False:
            # Every entity this field targets must already carry a value.
            merged_entity_types = update_data.get('entity_types', db_field.entity_types)
            missing = _missing_required_owners(db, db_field, entity_types=merged_entity_types)
            if missing:
                detail = ", ".join(f"{count} {entity_type}(s)" for entity_type, count in sorted(missing.items()))
                raise ValueError(
                    f"Cannot make field required. {detail} lack values for this field. "
                    f"Please provide values for all of them before making the field required."
                )

        # Narrowing entity_types would orphan values that are already stored.
        if 'entity_types' in update_data:
            _assert_no_orphaned_values(db, db_field, update_data['entity_types'])

        # Changing the type, the rules or the option list invalidates values
        # that are already stored.
        if (
            merged_type != db_field.field_type
            or merged_options != db_field.options
            or merged_rules != db_field.validation_rules
        ):
            _assert_existing_values_valid(db, db_field, merged_type, merged_options, merged_rules)

        if 'options' in update_data:
            update_data['options'] = merged_options

        # Validate the merged default BEFORE mutating the ORM object, so a
        # rejected update never leaves the session dirty.
        merged_default = update_data.get('default_value', db_field.default_value)
        if merged_default is not None:
            candidate = CustomFieldDefinition(
                id=db_field.id,
                name=new_name,
                slug=new_slug,
                field_type=merged_type,
                description=update_data.get('description', db_field.description),
                project_id=db_field.project_id,
                is_required=update_data.get('is_required', db_field.is_required),
                default_value=merged_default,
                options=merged_options,
                validation_rules=merged_rules,
                entity_types=update_data.get('entity_types', db_field.entity_types),
            )
            error = validate_custom_field_value(merged_default, candidate)
            if error:
                raise ValueError(error)

        for key, value in update_data.items():
            setattr(db_field, key, value)

        safe_commit(db)
        db.refresh(db_field)
        
        # Create audit trail
        try:
            from ..services.audit_service import get_audit_service
            from ..schemas_audit import AuditTrailCreate
            audit_service = get_audit_service(db)
            changes = ', '.join(sorted(update_data.keys()))
            audit_data = AuditTrailCreate(
                user_id=user_id,
                action="update",
                entity_type=EntityType.CUSTOM_FIELD,
                entity_id=db_field.id,
                project_id=db_field.project_id,
                description=f"Updated custom field definition '{db_field.name}' in project {db_field.project_id}. Changes: {changes}",
                ip_address=None,
                user_agent=None
            )
            audit_service.create_audit_trail(audit_data)
        except Exception as e:
            logger.warning(f"Failed to create audit trail for custom field definition update: {e}")
        
        return db_field


def delete_custom_field_definition(db: Session, field_id: int, user_id: Optional[int] = None):
    db_field = db.query(CustomFieldDefinition).filter(CustomFieldDefinition.id == field_id).first()
    if db_field:
        field_name = db_field.name
        project_id = db_field.project_id
        # Values first: field_definition_id is NOT NULL, so deleting the parent
        # through the ORM would null it and fail the flush.
        db.query(CustomFieldValue).filter(
            CustomFieldValue.field_definition_id == field_id
        ).delete(synchronize_session=False)
        db.delete(db_field)
        safe_commit(db)
        
        # Create audit trail
        try:
            from ..services.audit_service import get_audit_service
            from ..schemas_audit import AuditTrailCreate
            audit_service = get_audit_service(db)
            audit_data = AuditTrailCreate(
                user_id=user_id,
                action="delete",
                entity_type=EntityType.CUSTOM_FIELD,
                entity_id=field_id,
                project_id=project_id,
                description=f"Deleted custom field definition '{field_name}' from project {project_id}",
                ip_address=None,
                user_agent=None
            )
            audit_service.create_audit_trail(audit_data)
        except Exception as e:
            logger.warning(f"Failed to create audit trail for custom field definition delete: {e}")
    
    return db_field


# Custom Field Value CRUD
def get_custom_field_value(db: Session, value_id: int):
    return db.query(CustomFieldValue).filter(CustomFieldValue.id == value_id).first()


_CUSTOM_FIELD_ENTITY_COLUMNS = {
    "test_case": "test_case_id",
    "test_run": "test_run_id",
    "defect": "defect_id",
    "requirement": "requirement_id",
}

# Owner models per entity type, used to count the entities a required field
# would have to cover. Test cases are the odd one out: the project comes from
# the suite and soft-deleted rows must not count.
_CUSTOM_FIELD_OWNER_MODELS = {
    "test_run": TestRun,
    "defect": Defect,
    "requirement": Requirement,
}


def _applied_entity_types(field_definition: CustomFieldDefinition) -> List[str]:
    """Entity types a definition targets; legacy NULL means test cases only."""
    if not field_definition.entity_types:
        return ["test_case"]
    return [entity_type for entity_type in field_definition.entity_types if entity_type in _CUSTOM_FIELD_ENTITY_COLUMNS]


def _entity_owner_ids(db: Session, entity_type: str, project_id: int) -> set:
    if entity_type == "test_case":
        rows = (
            db.query(TestCase.id)
            .join(TestSuite, TestCase.test_suite_id == TestSuite.id)
            .filter(
                TestSuite.project_id == project_id,
                (TestCase.is_deleted.is_(None)) | (TestCase.is_deleted.is_(False)),
            )
            .all()
        )
    else:
        model = _CUSTOM_FIELD_OWNER_MODELS.get(entity_type)
        if model is None:
            return set()
        rows = db.query(model.id).filter(model.project_id == project_id).all()
    return {row[0] for row in rows}


def _valued_owner_ids(db: Session, field_definition_id: int) -> dict:
    """Map entity type -> set of owner ids that already hold a non-empty value."""
    entity_types = list(_CUSTOM_FIELD_ENTITY_COLUMNS)
    columns = [getattr(CustomFieldValue, _CUSTOM_FIELD_ENTITY_COLUMNS[t]) for t in entity_types]
    rows = db.query(*columns, CustomFieldValue.value).filter(
        CustomFieldValue.field_definition_id == field_definition_id
    ).all()
    return {
        entity_type: {
            row[index] for row in rows
            if row[index] is not None and row[-1] is not None and str(row[-1]).strip() != ""
        }
        for index, entity_type in enumerate(entity_types)
    }


def _missing_required_owners(db: Session, field_definition: CustomFieldDefinition, entity_types=None) -> dict:
    """Per entity type, how many targeted entities still lack a value."""
    valued = _valued_owner_ids(db, field_definition.id)
    missing = {}
    targets = entity_types if entity_types is not None else _applied_entity_types(field_definition)
    targets = [t for t in targets if t in _CUSTOM_FIELD_ENTITY_COLUMNS] or ["test_case"]
    for entity_type in targets:
        gap = len(_entity_owner_ids(db, entity_type, field_definition.project_id) - valued.get(entity_type, set()))
        if gap:
            missing[entity_type] = gap
    return missing


def _assert_no_orphaned_values(db: Session, field_definition: CustomFieldDefinition, new_entity_types: List[str]) -> None:
    """Refuse to drop an entity type that still has stored values."""
    kept = set(new_entity_types or [])
    valued = _valued_owner_ids(db, field_definition.id)
    orphaned = sorted(t for t, ids in valued.items() if ids and t not in kept)
    if orphaned:
        raise ValueError(
            f"Custom field '{field_definition.name}' still has values on: {', '.join(orphaned)}. "
            "Clear those values before removing them from entity_types."
        )


def _assert_existing_values_valid(
    db: Session,
    field_definition: CustomFieldDefinition,
    field_type,
    options,
    validation_rules,
) -> None:
    """Refuse a type/options change that would leave stored values invalid."""
    candidate = CustomFieldDefinition(
        id=field_definition.id,
        name=field_definition.name,
        slug=field_definition.slug,
        field_type=field_type,
        description=field_definition.description,
        project_id=field_definition.project_id,
        is_required=field_definition.is_required,
        default_value=field_definition.default_value,
        options=options,
        validation_rules=validation_rules,
        entity_types=field_definition.entity_types,
    )
    invalid = 0
    for value in db.query(CustomFieldValue).filter(
        CustomFieldValue.field_definition_id == field_definition.id
    ):
        if value.entity_type is not None and not field_definition_applies_to(field_definition, value.entity_type):
            continue
        if validate_custom_field_value(value.value, candidate):
            invalid += 1
    if invalid:
        raise ValueError(
            f"{invalid} existing value(s) would no longer be valid for custom field "
            f"'{field_definition.name}' under the new type/options. Clear them first."
        )


def get_custom_field_values(
    db: Session,
    test_case_id: Optional[int] = None,
    field_definition_id: Optional[int] = None,
    entity_type: Optional[str] = None,
    entity_id: Optional[int] = None,
    test_run_id: Optional[int] = None,
    defect_id: Optional[int] = None,
    requirement_id: Optional[int] = None,
):
    """Fetch custom field values, filterable by any of the four entity owners.

    Callers can use either the legacy keyword (``test_case_id``) or the
    polymorphic pair (``entity_type``, ``entity_id``).
    """
    query = db.query(CustomFieldValue)
    if test_case_id is not None:
        query = query.filter(CustomFieldValue.test_case_id == test_case_id)
    if test_run_id is not None:
        query = query.filter(CustomFieldValue.test_run_id == test_run_id)
    if defect_id is not None:
        query = query.filter(CustomFieldValue.defect_id == defect_id)
    if requirement_id is not None:
        query = query.filter(CustomFieldValue.requirement_id == requirement_id)
    if entity_type and entity_id is not None:
        column_name = _CUSTOM_FIELD_ENTITY_COLUMNS.get(entity_type)
        if column_name:
            query = query.filter(getattr(CustomFieldValue, column_name) == entity_id)
    if field_definition_id:
        query = query.filter(CustomFieldValue.field_definition_id == field_definition_id)
    return query.all()


def _resolve_custom_field_owner(db: Session, value):
    """Return ``(entity_type, project_id)`` for whichever entity owns the
    value. Raises ``ValueError`` if no owner or the owner can't be
    resolved to a project.
    """
    from ..models import TestCase, TestRun, Defect, Requirement, TestSuite

    if value.test_case_id is not None:
        owner = db.query(TestCase).filter(TestCase.id == value.test_case_id).first()
        if not owner or getattr(owner, "is_deleted", False):
            raise ValueError(f"Test case {value.test_case_id} not found")
        suite = db.query(TestSuite).filter(TestSuite.id == owner.test_suite_id).first()
        return "test_case", (suite.project_id if suite else None)
    if value.test_run_id is not None:
        owner = db.query(TestRun).filter(TestRun.id == value.test_run_id).first()
        if not owner:
            raise ValueError(f"Test run {value.test_run_id} not found")
        return "test_run", owner.project_id
    if value.defect_id is not None:
        owner = db.query(Defect).filter(Defect.id == value.defect_id).first()
        if not owner:
            raise ValueError(f"Defect {value.defect_id} not found")
        return "defect", owner.project_id
    if value.requirement_id is not None:
        owner = db.query(Requirement).filter(Requirement.id == value.requirement_id).first()
        if not owner:
            raise ValueError(f"Requirement {value.requirement_id} not found")
        return "requirement", owner.project_id
    raise ValueError("Custom field value has no entity owner")


def _value_owner_audit_target(value: CustomFieldValue):
    """Audit target for a value change: the owning entity, so the edit appears in
    that entity's history instead of pointing at an unreachable value row id."""
    try:
        return EntityType(value.entity_type), value.entity_id
    except ValueError:
        return EntityType.CUSTOM_FIELD, value.id


def _format_custom_field_value_owner(value: CustomFieldValue) -> str:
    if value.test_case_id is not None:
        return f"test_case={value.test_case_id}"
    if value.test_run_id is not None:
        return f"test_run={value.test_run_id}"
    if value.defect_id is not None:
        return f"defect={value.defect_id}"
    if value.requirement_id is not None:
        return f"requirement={value.requirement_id}"
    return "unknown entity"


def field_definition_applies_to(field_definition: CustomFieldDefinition, entity_type: str) -> bool:
    """Whether a definition is applicable to the given entity type.

    Legacy definitions (``entity_types`` NULL/empty) implicitly apply to
    test cases only, matching the pre-unification behavior so existing
    data and queries keep working.
    """
    if not field_definition.entity_types:
        return entity_type == "test_case"
    return entity_type in field_definition.entity_types


def _as_utc(value: datetime) -> datetime:
    """Normalise a parsed date for comparison.

    ``datetime.fromisoformat`` returns both naive and offset-aware datetimes
    depending on the payload; comparing the two directly raises TypeError, so
    everything is normalised to UTC (a naive value is read as UTC).
    """
    return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _selection_options(field: CustomFieldDefinition) -> list[str]:
    options = field.options
    if isinstance(options, dict):
        options = options.get("values") or options.get("options") or []
    return [str(item).strip() for item in options] if isinstance(options, list) else []


def _multiselect_tokens(text: str, field: CustomFieldDefinition) -> list[str]:
    text = text.strip()
    tokens = text.split(",")
    if text.startswith("[") and text not in _selection_options(field):
        try:
            legacy = json.loads(text)
        except (ValueError, RecursionError):
            legacy = None
        if isinstance(legacy, list) and all(isinstance(item, str) for item in legacy):
            tokens = legacy
    return list(dict.fromkeys(item.strip() for item in tokens if item.strip()))


def validate_custom_field_value(value: Optional[str], field_definition: CustomFieldDefinition) -> Optional[str]:
    """
    Validate a custom field value against its definition's validation rules.
    Returns error message if validation fails, None if valid.
    """
    value_str = "" if value is None else str(value)
    normalized_value = value_str.strip()

    if len(value_str) > 10000:
        return f"Field '{field_definition.name}' value is too long (max 10000 characters)"

    # For boolean fields, "true"/"false" are both valid explicit values.
    if field_definition.field_type == CustomFieldType.BOOLEAN:
        if normalized_value == "":
            return None if not field_definition.is_required else f"Field '{field_definition.name}' is required"
        if normalized_value.lower() not in {"true", "false"}:
            return f"Field '{field_definition.name}' must be either true or false"
        return None

    if normalized_value == "":
        return None if not field_definition.is_required else f"Field '{field_definition.name}' is required"

    field_type = field_definition.field_type
    if field_type == CustomFieldType.MULTISELECT:
        selected_values = _multiselect_tokens(value_str, field_definition)
        if not selected_values:
            return f"Field '{field_definition.name}' must contain a selection"
    else:
        selected_values = [normalized_value]

    # Basic type parsing applies even when the field defines no rules:
    # a number field must hold a number, a date field a date.
    parsed_number = None
    parsed_date = None
    if field_type == CustomFieldType.NUMBER:
        import math as _math
        if '_' in normalized_value:
            return f"Field '{field_definition.name}' must be a valid number"
        try:
            parsed_number = float(normalized_value)
        except (ValueError, TypeError, OverflowError):
            return f"Field '{field_definition.name}' must be a valid number"
        if not _math.isfinite(parsed_number):
            return f"Field '{field_definition.name}' must be a valid number"
    elif field_type == CustomFieldType.DATE:
        try:
            parsed_date = _as_utc(datetime.fromisoformat(normalized_value))
        except (ValueError, TypeError):
            return f"Field '{field_definition.name}' must be a valid date in ISO format (YYYY-MM-DD)"

    # Option membership is a property of the options list, not of the rule set,
    # so it is checked even for fields that define no validation rules.
    if field_type in (CustomFieldType.SELECT, CustomFieldType.MULTISELECT) and field_definition.options:
        # Legacy rows may still hold {"values": [...]} / {"options": [...]} dicts;
        # membership must test the option list, not the dict keys.
        valid_options = _selection_options(field_definition)
        invalid_values = [v for v in selected_values if v not in valid_options]
        if invalid_values:
            return (
                f"Invalid option{'s' if len(invalid_values) > 1 else ''} for field "
                f"'{field_definition.name}': {', '.join(invalid_values)}. "
                f"Valid options: {valid_options}"
            )

    # Apply validation rules
    if field_definition.validation_rules:
        rules = field_definition.validation_rules

        if field_type == CustomFieldType.TEXT:
            min_length = rules.get('min_length')
            max_length = rules.get('max_length')
            regex_pattern = rules.get('regex_pattern')
            
            if isinstance(min_length, int) and not isinstance(min_length, bool) and len(normalized_value) < min_length:
                return f"Field '{field_definition.name}' too short. Minimum length: {min_length}"

            if isinstance(max_length, int) and not isinstance(max_length, bool) and len(normalized_value) > max_length:
                return f"Field '{field_definition.name}' too long. Maximum length: {max_length}"

            if regex_pattern:
                try:
                    if not re.fullmatch(regex_pattern, normalized_value):
                        return f"Field '{field_definition.name}' does not match required pattern"
                except (re.error, TypeError):
                    return f"Field '{field_definition.name}' has an invalid validation pattern"
        
        elif field_type == CustomFieldType.NUMBER:
            try:
                import math as _math
                num_value = parsed_number
                min_value = rules.get('min_value')
                max_value = rules.get('max_value')
                integer_only = rules.get('integer_only', False)

                for bound in (min_value, max_value):
                    if bound is not None and (
                        not isinstance(bound, (int, float)) or isinstance(bound, bool)
                        or not _math.isfinite(float(bound))
                    ):
                        return f"Field '{field_definition.name}' has invalid validation rules"

                # float(...).is_integer() so 1.0, " 5", "+3" and 1e3 are accepted.
                if integer_only and not num_value.is_integer():
                    return f"Field '{field_definition.name}' must be an integer"

                if min_value is not None and num_value < min_value:
                    return f"Field '{field_definition.name}' too small. Minimum value: {min_value}"

                if max_value is not None and num_value > max_value:
                    return f"Field '{field_definition.name}' too large. Maximum value: {max_value}"
            except (ValueError, TypeError, OverflowError):
                return f"Field '{field_definition.name}' must be a valid number"
        
        elif field_type == CustomFieldType.DATE:
            try:
                date_value = parsed_date
                min_date = rules.get('min_date')
                max_date = rules.get('max_date')
                future_only = rules.get('future_only', False)
                past_only = rules.get('past_only', False)
                now = datetime.now(timezone.utc)

                if min_date:
                    if date_value < _as_utc(datetime.fromisoformat(min_date)):
                        return f"Field '{field_definition.name}' must be after {min_date}"

                if max_date:
                    if date_value > _as_utc(datetime.fromisoformat(max_date)):
                        return f"Field '{field_definition.name}' must be before {max_date}"

                if future_only and date_value <= now:
                    return f"Field '{field_definition.name}' must be a future date"

                if past_only and date_value >= now:
                    return f"Field '{field_definition.name}' must be a past date"
            except (ValueError, TypeError):
                return f"Field '{field_definition.name}' must be a valid date in ISO format (YYYY-MM-DD)"
        
        elif field_type in [CustomFieldType.SELECT, CustomFieldType.MULTISELECT]:
            # min_length/max_length mean "number of selected options", not string
            # length — a single select always holds exactly one option.
            min_length = rules.get('min_length')
            max_length = rules.get('max_length')
            selected_count = len(selected_values)

            if isinstance(min_length, int) and not isinstance(min_length, bool) and selected_count < min_length:
                return f"Field '{field_definition.name}' needs at least {min_length} option(s)"
            if isinstance(max_length, int) and not isinstance(max_length, bool) and selected_count > max_length:
                return f"Field '{field_definition.name}' allows at most {max_length} option(s)"
    
    return None


def _canonicalize_custom_field_value(raw_value, field_definition: CustomFieldDefinition):
    """Return the stored form: trimmed select, lower-cased boolean,
    de-duplicated multiselect tokens. Other types keep their raw string."""
    if raw_value is None:
        return None
    text = str(raw_value)
    if field_definition.field_type == CustomFieldType.BOOLEAN:
        return text.strip().lower() or None
    if field_definition.field_type == CustomFieldType.MULTISELECT:
        tokens = _multiselect_tokens(text, field_definition)
        return ', '.join(tokens) or None
    if field_definition.field_type == CustomFieldType.SELECT:
        return text.strip() or None
    return text


def stage_case_field_changes(
    db: Session,
    project_id: int,
    changes: dict[int, Optional[str]],
    *,
    existing: Optional[TestCase] = None,
    can_clear: bool = False,
) -> list[CustomFieldValue]:
    """Validate the entire form before staging changes in its case transaction."""
    definitions = {
        field.id: field for field in db.query(CustomFieldDefinition).filter(
            CustomFieldDefinition.project_id == project_id
        ).all() if field_definition_applies_to(field, "test_case")
    }
    if changes.keys() - definitions.keys():
        raise ValueError("A custom field is no longer available for this project and entity")
    saved: dict[int, CustomFieldValue] = {}
    if existing is not None:
        # Serialize first writes to a field that has no value row to lock yet.
        db.query(TestCase.id).filter(TestCase.id == existing.id).with_for_update().one()
        rows = db.query(CustomFieldValue).filter(
            CustomFieldValue.test_case_id == existing.id
        ).populate_existing().all()
        for row in rows:
            if row.field_definition_id in saved and row.field_definition_id in changes:
                raise ValueError("Multiple stored values exist for this custom field")
            saved[row.field_definition_id] = row
    pending: list[tuple[int, Optional[str]]] = []
    for field_id, field in definitions.items():
        row = saved.get(field_id)
        if existing is not None and field_id not in changes:
            if field.is_required and not (row and (row.value or "").strip()):
                raise ValueError(f"Field '{field.name}' is required")
            continue
        raw = changes.get(field_id, field.default_value)
        value = _canonicalize_custom_field_value(raw, field) if raw and raw.strip() else None
        error = validate_custom_field_value(value, field)
        if error:
            raise ValueError(error)
        if not value and row and not can_clear:
            raise PermissionError(f"Insufficient permissions to clear '{field.name}'")
        pending.append((field_id, value))

    additions: list[CustomFieldValue] = []
    for field_id, value in pending:
        row = saved.get(field_id)
        if row is not None:
            if value is None:
                db.delete(row)
            else:
                row.value = value
        elif value is not None:
            additions.append(CustomFieldValue(field_definition_id=field_id, value=value))
    return additions


def create_custom_field_value(db: Session, value: CustomFieldValueCreate, user_id: Optional[int] = None):
    # Get field definition to validate against
    field_definition = db.query(CustomFieldDefinition).filter(
        CustomFieldDefinition.id == value.field_definition_id
    ).first()
    if not field_definition:
        raise ValueError(f"Custom field definition with id {value.field_definition_id} does not exist")

    # Resolve which entity owns this value and the project it lives in.
    entity_type, owner_project_id = _resolve_custom_field_owner(db, value)
    if owner_project_id is None:
        raise ValueError("Could not resolve project for the entity that owns this custom field value")

    if field_definition.project_id != owner_project_id:
        raise ValueError(
            f"Field definition belongs to project {field_definition.project_id} but the target "
            f"{entity_type} belongs to project {owner_project_id}. Cross-project field assignment is not allowed."
        )
    if not field_definition_applies_to(field_definition, entity_type):
        raise ValueError(
            f"Custom field '{field_definition.name}' does not apply to {entity_type}. "
            "Update the definition's entity_types to include it."
        )

    # One value per (field, entity): the UI keys off that, so a second row would
    # be invisible in the editor and ambiguous in exports.
    owner_column = getattr(CustomFieldValue, _CUSTOM_FIELD_ENTITY_COLUMNS[entity_type])
    duplicate = db.query(CustomFieldValue.id).filter(
        CustomFieldValue.field_definition_id == field_definition.id,
        owner_column == getattr(value, _CUSTOM_FIELD_ENTITY_COLUMNS[entity_type]),
    ).first()
    if duplicate:
        raise ValueError(
            f"Custom field '{field_definition.name}' already has a value for this {entity_type}. "
            "Update the existing value instead of adding another."
        )

    # An omitted/empty value falls back to the definition default; with no
    # default, creating an empty row is rejected (it would block any later
    # real value via the duplicate check above and count as "present").
    effective_value = value.value
    if effective_value is None or str(effective_value).strip() == "":
        if field_definition.default_value is not None and str(field_definition.default_value).strip() != "":
            effective_value = field_definition.default_value
        elif not field_definition.is_required:
            raise ValueError(
                f"Custom field '{field_definition.name}' value must not be empty. "
                "Delete the existing value instead to clear it."
            )

    effective_value = _canonicalize_custom_field_value(effective_value, field_definition)
    if effective_value is None:
        raise ValueError(f"Field '{field_definition.name}' must not be empty")

    # Validate value against field definition rules
    validation_error = validate_custom_field_value(effective_value, field_definition)
    if validation_error:
        raise ValueError(validation_error)

    value.value = effective_value
    db_value = CustomFieldValue(**value.model_dump(exclude_none=True))
    db.add(db_value)
    safe_commit(db)
    db.refresh(db_value)
    
    # Create audit trail
    try:
        from ..services.audit_service import get_audit_service
        from ..schemas_audit import AuditTrailCreate
        audit_service = get_audit_service(db)
        owner_summary = _format_custom_field_value_owner(db_value)
        owner_entity_type, owner_entity_id = _value_owner_audit_target(db_value)
        audit_data = AuditTrailCreate(
            user_id=user_id,
            action="create",
            entity_type=owner_entity_type,
            entity_id=owner_entity_id,
            project_id=field_definition.project_id,
            description=f"Created custom field value for field '{field_definition.name}' on {owner_summary} in project {field_definition.project_id}",
            ip_address=None,
            user_agent=None
        )
        audit_service.create_audit_trail(audit_data)
    except Exception as e:
        logger.warning(f"Failed to create audit trail for custom field value: {e}")
    
    return db_value


def update_custom_field_value(db: Session, value_id: int, value: CustomFieldValueUpdate, user_id: Optional[int] = None):
    db_value = db.query(CustomFieldValue).filter(CustomFieldValue.id == value_id).first()
    if not db_value:
        raise ValueError(f"Custom field value with id {value_id} does not exist")
    
    # Get field definition to validate against
    field_definition = db.query(CustomFieldDefinition).filter(
        CustomFieldDefinition.id == db_value.field_definition_id
    ).first()
    
    if not field_definition:
        raise ValueError(f"Custom field definition with id {db_value.field_definition_id} does not exist")
    
    # Updates only touch ``value``. Re-assigning ownership across entity
    # types would break referential semantics — callers create a new row
    # against the new entity and delete the old one.
    value_data = value.model_dump(exclude_unset=True)
    if "value" in value_data:
        canonical = _canonicalize_custom_field_value(value_data.get("value"), field_definition)
        # Only canonicalize non-empty values; an explicit clear (None/"")
        # keeps its current semantics and is validated below.
        if canonical is not None:
            value_data["value"] = canonical
        validation_error = validate_custom_field_value(value_data.get("value"), field_definition)
        if validation_error:
            raise ValueError(validation_error)

    for key, val in value_data.items():
        setattr(db_value, key, val)
    safe_commit(db)
    db.refresh(db_value)

    try:
        from ..services.audit_service import get_audit_service
        from ..schemas_audit import AuditTrailCreate
        audit_service = get_audit_service(db)
        changes = ', '.join(sorted(value_data.keys()))
        owner_summary = _format_custom_field_value_owner(db_value)
        owner_entity_type, owner_entity_id = _value_owner_audit_target(db_value)
        audit_data = AuditTrailCreate(
            user_id=user_id,
            action="update",
            entity_type=owner_entity_type,
            entity_id=owner_entity_id,
            project_id=field_definition.project_id,
            description=f"Updated custom field value for '{field_definition.name}' on {owner_summary}. Changes: {changes}",
            ip_address=None,
            user_agent=None
        )
        audit_service.create_audit_trail(audit_data)
    except Exception as e:
        logger.warning(f"Failed to create audit trail for custom field value update: {e}")

    return db_value


def delete_custom_field_value(db: Session, value_id: int, user_id: Optional[int] = None):
    db_value = db.query(CustomFieldValue).filter(CustomFieldValue.id == value_id).first()
    if db_value:
        # Get field definition for audit trail
        field_definition = db.query(CustomFieldDefinition).filter(
            CustomFieldDefinition.id == db_value.field_definition_id
        ).first()
        
        field_name = field_definition.name if field_definition else "unknown"
        project_id = field_definition.project_id if field_definition else None
        owner_summary = _format_custom_field_value_owner(db_value)

        # Deleting the row is how the UI clears a field, so it has to obey
        # "required" exactly like writing an empty value does.
        if field_definition and field_definition.is_required:
            raise ValueError(
                f"Custom field '{field_name}' is required and cannot be cleared"
            )

        owner_entity_type, owner_entity_id = _value_owner_audit_target(db_value)
        db.delete(db_value)
        safe_commit(db)
        
        # Create audit trail
        try:
            from ..services.audit_service import get_audit_service
            from ..schemas_audit import AuditTrailCreate
            audit_service = get_audit_service(db)
            audit_data = AuditTrailCreate(
                user_id=user_id,
                action="delete",
                entity_type=owner_entity_type,
                entity_id=owner_entity_id,
                project_id=project_id,
                description=f"Deleted custom field value for field '{field_name}' on {owner_summary}",
                ip_address=None,
                user_agent=None
            )
            audit_service.create_audit_trail(audit_data)
        except Exception as e:
            logger.warning(f"Failed to create audit trail for custom field value delete: {e}")
    
    return db_value


def get_test_case_with_custom_fields(db: Session, test_case_id: int):
    test_case = db.query(TestCase).options(
        selectinload(TestCase.custom_field_values).joinedload(CustomFieldValue.field_definition)
    ).filter(TestCase.id == test_case_id).first()
    return test_case

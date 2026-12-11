from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session
from typing import Optional, List
from pydantic import ValidationError

from ..database import get_db
from ..services.audit_service import AuditService, get_audit_service
from ..schemas_audit import (
    AuditTrailResponse, AuditTrailList, AuditTrailFilter,
    ActivitySummary, EntityHistory, AuditTrailUpdate
)
from .. import rbac
from ..auth import get_current_user_check_password_change
from ..models import AuditAction, EntityType
from ..services.request_context import get_request_client_ip, get_request_user_agent

router = APIRouter()


def _is_privileged(current_user) -> bool:
    """Superuser or global admin role — matches ``rbac.require_admin`` so
    admins who can manage audit config/deletion can also see global trails."""
    return bool(
        getattr(current_user, "is_superuser", False)
        or rbac.is_role(current_user, rbac.Role.ADMIN)
    )


def _record_audit_admin_action(db, current_user, description: str, entity_id=None, project_id=None, action=AuditAction.UPDATE):
    """Tombstone for audit-log administration itself, so tampering with the
    log is itself logged. Uses the always-audited SYSTEM_SETTING type."""
    from ..services.audit_service import AuditService
    from ..schemas_audit import AuditTrailCreate
    AuditService(db).create_audit_trail(AuditTrailCreate(
        user_id=current_user.id,
        action=action,
        entity_type=EntityType.SYSTEM_SETTING,
        entity_id=entity_id,
        project_id=project_id,
        description=description,
    ))

@router.get("", response_model=AuditTrailList)
async def get_audit_trails(
    user_id: Optional[int] = Query(None, ge=1, description="Filter by user ID"),
    action: Optional[AuditAction] = Query(None, description="Filter by action"),
    entity_type: Optional[EntityType] = Query(None, description="Filter by entity type"),
    entity_id: Optional[int] = Query(None, ge=1, description="Filter by entity ID"),
    project_id: Optional[int] = Query(None, ge=1, description="Filter by project ID"),
    date_from: Optional[str] = Query(None, description="Filter by date from (YYYY-MM-DD)"),
    date_to: Optional[str] = Query(None, description="Filter by date to (YYYY-MM-DD)"),
    search: Optional[str] = Query(None, description="Search in description, entity type, and action"),
    limit: int = Query(50, ge=1, le=1000, description="Number of items to return"),
    offset: int = Query(0, ge=0, description="Number of items to skip"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Get audit trails with filtering and pagination.
    Requires view permissions for the requested entities.
    """
    # Permission before existence, so unauthorized callers can't probe
    # which project IDs exist by distinguishing 403 from 404.
    if project_id and not _is_privileged(current_user) and not rbac.has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Not enough permissions to view audit trails for this project")

    if project_id:
        from ..models import Project
        project = db.query(Project).filter(Project.id == project_id).first()
        if not project:
            raise HTTPException(status_code=404, detail="Project not found")

    # Build filter object
    try:
        filters = AuditTrailFilter(
            user_id=user_id,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            project_id=project_id,
            date_from=date_from,
            date_to=date_to,
            search=search,
            limit=limit,
            offset=offset
        )
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    if filters.date_from and filters.date_to and filters.date_from > filters.date_to:
        raise HTTPException(status_code=400, detail="date_from cannot be after date_to")

    accessible_project_ids = [project.id for project in rbac.get_accessible_projects(current_user, db)]
    audit_trails, total = audit_service.get_visible_audit_trails(
        filters,
        current_user_id=current_user.id,
        accessible_project_ids=accessible_project_ids,
        is_superuser=_is_privileged(current_user),
    )

    return AuditTrailList(
        items=[AuditTrailResponse.from_orm(audit) for audit in audit_trails],
        total=total,
        limit=limit,
        offset=offset
    )

@router.get("/recent", response_model=List[AuditTrailResponse])
async def get_recent_activities(
    limit: int = Query(50, ge=1, le=1000, description="Number of items to return"),
    project_id: Optional[int] = Query(None, ge=1, description="Filter by project ID"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Get recent activities.
    Returns activities the current user has permission to see.
    """
    # Check project permissions if project_id is specified
    if project_id and not _is_privileged(current_user) and not rbac.has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Not enough permissions to view activities for this project")

    filters = AuditTrailFilter(limit=limit, project_id=project_id)
    accessible_project_ids = [project.id for project in rbac.get_accessible_projects(current_user, db)]
    activities, _ = audit_service.get_visible_audit_trails(
        filters,
        current_user_id=current_user.id,
        accessible_project_ids=accessible_project_ids,
        is_superuser=_is_privileged(current_user),
    )

    return [AuditTrailResponse.from_orm(activity) for activity in activities]

@router.get("/project-counts")
async def get_project_audit_counts(
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Return audit-log counts per project, limited to projects the user may
    purge (manage permission, or superuser). Used to decide which projects
    are eligible for per-project deletion.
    """
    counts = audit_service.get_project_audit_counts()
    result = {}
    for project_id, count in counts:
        if project_id is None:
            continue
        if _is_privileged(current_user) or rbac.has_permission(current_user, "manage_projects", project_id, db):
            result[project_id] = count
    return result

@router.get("/{audit_id}", response_model=AuditTrailResponse)
async def get_audit_trail(
    audit_id: int,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Get a specific audit trail by ID.
    Requires view permissions for the related entity.
    """
    audit_trail = audit_service.get_audit_trail_by_id(audit_id)
    if not audit_trail:
        raise HTTPException(status_code=404, detail="Audit trail not found")

    # Check permissions
    if (audit_trail.user_id != current_user.id
        and not (audit_trail.project_id and rbac.has_permission(current_user, "view", audit_trail.project_id, db))
        and not _is_privileged(current_user)):
        raise HTTPException(status_code=403, detail="Not enough permissions to view this audit trail")

    return AuditTrailResponse.from_orm(audit_trail)

@router.get("/entity/{entity_type}/{entity_id}", response_model=EntityHistory)
async def get_entity_history(
    entity_type: EntityType,
    entity_id: int,
    limit: int = Query(100, ge=1, le=1000, description="Number of items to return"),
    offset: int = Query(0, ge=0, description="Number of items to skip"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Get complete history for a specific entity.
    Requires view permissions for the entity.
    """
    privileged = _is_privileged(current_user)
    if not privileged:
        entity_type_value = entity_type.value
        if entity_type_value == "project":
            if not rbac.has_permission(current_user, "view", entity_id, db):
                raise HTTPException(status_code=403, detail="Not enough permissions to view this entity history")
        elif entity_type_value == "user":
            # Users can only view their own user history
            if entity_id != current_user.id:
                raise HTTPException(status_code=403, detail="Not enough permissions to view this entity history")
        else:
            # For project-related entities, if the entity still exists and has
            # a project, require view on it. A deleted entity must NOT 404:
            # its audit history is exactly what should survive deletion; the
            # per-row filter below then decides visibility.
            from ..models import TestCase, TestSuite, TestRun, TestResult, TestPlan, Requirement, Defect, Milestone
            entity_map = {
                "test_case": TestCase,
                "test_suite": TestSuite,
                "test_run": TestRun,
                "test_result": TestResult,
                "test_plan": TestPlan,
                "requirement": Requirement,
                "defect": Defect,
                "milestone": Milestone
            }
            model_class = entity_map.get(entity_type_value)
            if model_class:
                entity = db.query(model_class).filter(model_class.id == entity_id).first()
                if entity is not None and hasattr(entity, 'project_id') and entity.project_id:
                    if not rbac.has_permission(current_user, "view", entity.project_id, db):
                        raise HTTPException(status_code=403, detail="Not enough permissions to view this entity history")

    history = audit_service.get_entity_history(entity_type.value, entity_id)

    # Filter history based on permissions
    filtered_history = []
    for audit in history.history:
        if (audit.user_id == current_user.id
            or (audit.project_id and rbac.has_permission(current_user, "view", audit.project_id, db))
            or privileged):
            filtered_history.append(audit)

    return EntityHistory(
        entity_type=history.entity_type,
        entity_id=history.entity_id,
        total_changes=len(filtered_history),
        history=filtered_history[offset:offset + limit]
    )

@router.get("/user/{user_id}/summary", response_model=ActivitySummary)
async def get_user_activity_summary(
    user_id: int,
    days: int = Query(30, ge=1, le=365, description="Number of days to look back"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Get activity summary for a specific user.
    Users can only see their own summary unless they're admin.
    """
    if user_id != current_user.id and not _is_privileged(current_user):
        raise HTTPException(status_code=403, detail="Not enough permissions to view user activity summary")

    summary = audit_service.get_user_activity_summary(user_id, days)
    return summary

@router.get("/project/{project_id}/summary", response_model=ActivitySummary)
async def get_project_activity_summary(
    project_id: int,
    days: int = Query(30, ge=1, le=365, description="Number of days to look back"),
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Get activity summary for a specific project.
    Requires view permissions for the project.
    """
    if not _is_privileged(current_user) and not rbac.has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Not enough permissions to view project activity summary")

    summary = audit_service.get_project_activity_summary(project_id, days)
    return summary

@router.put("/{audit_id}", response_model=AuditTrailResponse)
async def update_audit_trail(
    audit_id: int,
    update_data: AuditTrailUpdate,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Update audit trail metadata (limited fields for security).
    Only admins can update audit trails.
    """
    if not _is_privileged(current_user):
        raise HTTPException(status_code=403, detail="Only admins can update audit trails")

    audit_trail = audit_service.update_audit_trail(audit_id, update_data)
    if not audit_trail:
        raise HTTPException(status_code=404, detail="Audit trail not found")

    # Tampering with the log is itself logged.
    _record_audit_admin_action(
        db, current_user,
        f"Audit trail {audit_id} metadata updated by admin",
        entity_id=audit_id, project_id=audit_trail.project_id,
    )
    return AuditTrailResponse.from_orm(audit_trail)

@router.delete("/{audit_id}")
async def delete_audit_trail(
    audit_id: int,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Delete audit trail.
    Only admins can delete audit trails.
    """
    if not _is_privileged(current_user):
        raise HTTPException(status_code=403, detail="Only admins can delete audit trails")

    existing = audit_service.get_audit_trail_by_id(audit_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Audit trail not found")
    deleted_project_id = existing.project_id

    success = audit_service.delete_audit_trail(audit_id)
    if not success:
        raise HTTPException(status_code=404, detail="Audit trail not found")

    # Tampering with the log is itself logged.
    _record_audit_admin_action(
        db, current_user,
        f"Audit trail {audit_id} deleted by admin",
        entity_id=audit_id, project_id=deleted_project_id, action=AuditAction.DELETE,
    )
    return {"message": "Audit trail deleted successfully"}

@router.delete("/project/{project_id}")
async def delete_project_audit_trails(
    project_id: int,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Delete all audit trails for a specific project.
    Requires project-level manage permission (or superuser).
    """
    from ..models import Project
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    if not _is_privileged(current_user) and not rbac.has_permission(current_user, "manage_projects", project_id, db):
        raise HTTPException(
            status_code=403,
            detail="Not enough permissions to delete audit trails for this project",
        )

    deleted = audit_service.delete_project_audit_trails(project_id)

    # Record the purge itself so the action is not silently lost. Use the
    # always-audited SYSTEM_SETTING type (project_id keeps it in the project
    # feed) so the tombstone survives even when project auditing is off.
    _record_audit_admin_action(
        db, current_user,
        f"Deleted {deleted} audit trail records for project {project_id}",
        entity_id=project_id, project_id=project_id, action=AuditAction.DELETE,
    )

    return {"message": f"Successfully deleted {deleted} audit trail records", "deleted": deleted}

# Endpoint to create audit trails (used by other services)
@router.post("", response_model=AuditTrailResponse)
async def create_audit_trail(
    audit_data: dict,
    request: Request,
    db: Session = Depends(get_db),
    current_user = Depends(get_current_user_check_password_change),
    audit_service: AuditService = Depends(get_audit_service)
):
    """
    Create a new audit trail entry.

    Internal services log audits in-process via ``AuditService``; this HTTP
    endpoint is restricted to admins/superusers so ordinary users cannot
    forge audit entries for arbitrary entities or actions.
    """
    if not _is_privileged(current_user):
        raise HTTPException(
            status_code=403,
            detail="Only admins can create audit trails via this endpoint",
        )
    # Extract client information
    client_ip = get_request_client_ip(request)
    user_agent = get_request_user_agent(request)
    
    # Add client info to audit data
    audit_data["ip_address"] = client_ip
    audit_data["user_agent"] = user_agent
    audit_data["user_id"] = current_user.id

    from ..schemas_audit import AuditTrailCreate
    try:
        audit_create = AuditTrailCreate(**audit_data)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    # Referenced project/entity must exist, so entries can't attribute
    # actions to entities that were never there.
    if audit_create.project_id:
        from ..models import Project
        if not db.query(Project).filter(Project.id == audit_create.project_id).first():
            raise HTTPException(status_code=404, detail="Project not found")

    if audit_create.entity_id:
        from ..models import (
            TestCase, TestSuite, TestRun, TestResult, TestPlan,
            Requirement, Defect, Milestone, User,
        )
        entity_models = {
            EntityType.TEST_CASE: TestCase,
            EntityType.TEST_SUITE: TestSuite,
            EntityType.TEST_RUN: TestRun,
            EntityType.TEST_RESULT: TestResult,
            EntityType.TEST_PLAN: TestPlan,
            EntityType.REQUIREMENT: Requirement,
            EntityType.DEFECT: Defect,
            EntityType.MILESTONE: Milestone,
            EntityType.USER: User,
        }
        model_class = entity_models.get(audit_create.entity_type)
        if model_class and not db.query(model_class).filter(
            model_class.id == audit_create.entity_id
        ).first():
            raise HTTPException(status_code=404, detail="Entity not found")

    audit_trail = audit_service.create_audit_trail(audit_create)
    if audit_trail is None:
        raise HTTPException(status_code=409, detail="Audit trail logging is disabled for this entity type")
    return AuditTrailResponse.from_orm(audit_trail)


async def log_audit_event(
    db: Session,
    user_id: int,
    action: str,
    entity_type: str,
    entity_id: int = None,
    description: str = None,
    project_id: int = None,
    ip_address: str = None,
    user_agent: str = None
):
    """Helper function to log audit events"""
    try:
        from ..services.audit_service import AuditService
        from ..schemas_audit import AuditTrailCreate
        import logging
        
        logger = logging.getLogger(__name__)
        
        audit_service = AuditService(db)
        audit_data = AuditTrailCreate(
            user_id=user_id,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            description=description,
            project_id=project_id,
            ip_address=ip_address,
            user_agent=user_agent
        )
        audit_service.create_audit_trail(audit_data)
    except Exception as e:
        # Log error but don't fail the operation
        import logging
        logger = logging.getLogger(__name__)
        logger.error(f"Failed to create audit trail: {str(e)}", exc_info=True)

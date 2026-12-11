from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form
from sqlalchemy.orm import Session
from app import crud, crud_defect_management, models, schemas
from app.database import get_db
from app.auth import get_current_active_user
from app.rbac import has_permission, require_permission
from app.security_utils import validate_file_size, MAX_ATTACHMENT_SIZE
from app.services import notification_engine
from app.services.mentions import project_member_users, resolve_mentions
import logging
import os
import uuid
from datetime import datetime
import re
import pathlib

logger = logging.getLogger(__name__)

router = APIRouter()

# Security utilities for file handling
def sanitize_filename(filename: str) -> str:
    """Sanitize filename to prevent path traversal attacks.
    
    Removes null bytes, path separators, and other dangerous characters.
    Only allows alphanumeric, hyphens, underscores, and periods.
    """
    if not filename:
        raise ValueError("Filename cannot be empty")
    
    # Remove null bytes
    filename = filename.replace('\x00', '')
    
    # Remove path separators and dangerous patterns
    filename = re.sub(r'[<>:"|?*\\/]', '', filename)
    
    # Remove leading/trailing dots and spaces to prevent hidden files
    filename = filename.strip('. ')
    
    # Limit filename length
    if len(filename) > 255:
        filename = filename[:255]
    
    # Ensure filename is not empty after sanitization
    if not filename:
        raise ValueError("Filename is invalid after sanitization")
    
    return filename

def validate_file_path(file_path: str, allowed_base_dir: str) -> bool:
    """Validate that a file path is within the allowed base directory.
    
    Returns True if the path is safe, False otherwise.
    This prevents path traversal attacks in file deletion.
    """
    if not file_path or not allowed_base_dir:
        return False
    
    # Resolve both paths to absolute paths
    try:
        abs_file_path = pathlib.Path(file_path).resolve()
        abs_base_dir = pathlib.Path(allowed_base_dir).resolve()
        
        # Check if the file path is within the base directory
        # by checking if the base directory is a parent of the file path
        try:
            abs_file_path.relative_to(abs_base_dir)
            return True
        except ValueError:
            # Path is outside the base directory
            return False
    except (OSError, RuntimeError):
        return False


def _get_project_defect_or_404(db: Session, project_id: int, defect_id: int):
    """Fetch a defect, ensuring it belongs to the given project.

    Prevents broken object-level authorization (IDOR): a user with access to
    one project must not be able to read or mutate defect sub-resources
    (comments, attachments, history, sync) belonging to another project just
    by guessing a defect_id.
    """
    defect = crud_defect_management.get_defect_management_detail(db, defect_id=defect_id)
    if not defect or defect.project_id != project_id:
        raise HTTPException(status_code=404, detail="Defect not found")
    return defect


def _notify_defect_comment(
    db: Session,
    defect: "models.Defect",
    comment: "models.DefectComment",
    actor: "models.User",
    parent_author_id: Optional[int],
) -> None:
    """Best-effort notifications for a new defect comment: @mentioned members and
    the author of the comment being replied to. Both intents go through one
    :class:`NotificationBatch`, so the ladder collapses a parent author who is
    *also* @mentioned to a single row — the higher-priority mention — without any
    hand-rolled suppression (mirrors ``_notify_comment`` on requirements). Defect
    comments are not versioned saves, so there is no watch_change collision here;
    the ladder still applies should a defect ever become watchable. Never raises
    into the request."""
    try:
        mentioned = resolve_mentions(comment.comment, project_member_users(db, defect.project_id))
        reply_target = (
            parent_author_id if parent_author_id and parent_author_id != actor.id else None
        )
        if not mentioned and reply_target is None:
            return

        actor_name = notification_engine.actor_display_name(actor)
        label = defect.defect_id or defect.title or f"#{defect.id}"
        snippet = (comment.comment or "").strip()
        if len(snippet) > 140:
            snippet = snippet[:140].rstrip() + "…"

        batch = notification_engine.NotificationBatch()
        if mentioned:
            batch.add(
                category=notification_engine.MENTION,
                user_ids=list(mentioned),
                actor_id=actor.id,
                title="You were mentioned",
                message=f'{actor_name} mentioned you on {label}: "{snippet}"',
                related_entity_type="defect",
                related_entity_id=defect.id,
            )
        if reply_target is not None:
            batch.add(
                category=notification_engine.COMMENT_REPLY,
                user_ids=[reply_target],
                actor_id=actor.id,
                title="New reply to your comment",
                message=f'{actor_name} replied on {label}: "{snippet}"',
                related_entity_type="defect",
                related_entity_id=defect.id,
            )
        batch.flush(db)
    except Exception:
        logger.exception("Failed to create defect comment notifications for defect %s", defect.id)


def _get_project_integration_or_404(db: Session, project_id: int, integration_id: int):
    """Fetch an issue-tracker integration, ensuring it belongs to the project.

    Integrations store API credentials, so a user managing one project must not
    be able to read, mutate, test, or delete another project's integration by
    guessing an integration_id.
    """
    integration = crud_defect_management.get_issue_tracker_integration(db, integration_id=integration_id)
    if not integration or integration.project_id != project_id:
        raise HTTPException(status_code=404, detail="Integration not found")
    return integration


def _get_project_template_or_404(db: Session, project_id: int, template_id: int):
    """Fetch a defect template, ensuring it belongs to the given project."""
    template = db.query(models.DefectTemplate).filter(
        models.DefectTemplate.id == template_id
    ).first()
    if not template or template.project_id != project_id:
        raise HTTPException(status_code=404, detail="Template not found")
    return template

def _validate_management_links(db: Session, project_id: int, *, test_case_id=None, test_run_id=None,
                               requirement_id=None, assigned_to=None, duplicate_of=None, defect_id=None):
    """Mirror the main /defects link validation on the management paths.

    Without this, a caller could link a defect to another project's test
    case, run, requirement, assignee, or duplicate target.
    """
    if requirement_id is not None:
        req = db.query(models.Requirement).filter(models.Requirement.id == requirement_id).first()
        if req is None:
            raise HTTPException(status_code=404, detail="Requirement not found")
        if req.project_id != project_id:
            raise HTTPException(status_code=400, detail="Requirement does not belong to this project")
    if test_case_id is not None:
        case = crud.get_test_case(db, test_case_id=test_case_id)
        if case is None:
            raise HTTPException(status_code=404, detail="Test case not found")
        case_project = case.project_id if case.project_id is not None else (
            case.test_suite.project_id if getattr(case, "test_suite", None) else None)
        if case_project != project_id:
            raise HTTPException(status_code=400, detail="Test case does not belong to this project")
    if test_run_id is not None:
        run = crud.get_test_run(db, test_run_id=test_run_id)
        if run is None:
            raise HTTPException(status_code=404, detail="Test run not found")
        if run.project_id != project_id:
            raise HTTPException(status_code=400, detail="Test run does not belong to this project")
    if assigned_to is not None:
        user = db.query(models.User).filter(models.User.id == assigned_to).first()
        if user is None:
            raise HTTPException(status_code=404, detail="Assigned user not found")
        if not user.is_active or not has_permission(user, "read", project_id, db):
            raise HTTPException(status_code=400, detail="Assigned user does not have access to this project")
    if duplicate_of is not None:
        if defect_id is not None and duplicate_of == defect_id:
            raise HTTPException(status_code=400, detail="A defect cannot be a duplicate of itself")
        dup = db.query(models.Defect).filter(models.Defect.id == duplicate_of).first()
        if dup is None:
            raise HTTPException(status_code=404, detail="Duplicate defect not found")
        if dup.project_id != project_id:
            raise HTTPException(status_code=400, detail="Duplicate defect does not belong to this project")


# Defect Management Endpoints

@router.get("/projects/{project_id}/defects-management", response_model=List[schemas.DefectManagement])
def get_defects_management(
    project_id: int,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    status: Optional[str] = None,
    severity: Optional[str] = None,
    priority: Optional[str] = None,
    assigned_to: Optional[int] = None,
    search: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Get all defects for a project with advanced filtering"""
    # Check project access
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    return crud_defect_management.get_defects_management(
        db=db,
        project_id=project_id,
        skip=skip,
        limit=limit,
        status=status,
        severity=severity,
        priority=priority,
        assigned_to=assigned_to,
        search=search
    )

@router.get("/projects/{project_id}/defects-management/{defect_id}", response_model=schemas.DefectManagementDetail)
def get_defect_management_detail(
    project_id: int,
    defect_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Get detailed defect information with all related data"""
    # Check project access
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    defect = crud_defect_management.get_defect_management_detail(db, defect_id=defect_id)
    if not defect or defect.project_id != project_id:
        raise HTTPException(status_code=404, detail="Defect not found")
    
    return defect

@router.post("/projects/{project_id}/defects-management", response_model=schemas.DefectManagement)
def create_defect_management(
    project_id: int,
    defect: schemas.DefectManagementCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Create a new defect with enhanced fields"""
    # Check project access and write permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "write", project_id, db):
        raise HTTPException(status_code=403, detail="Write permission required")

    if defect.status == models.DefectStatus.CLOSED and not str(defect.resolution or "").strip():
        raise HTTPException(status_code=409, detail="Cannot close a defect without recording a resolution.")
    _validate_management_links(
        db, project_id,
        test_case_id=defect.test_case_id, test_run_id=defect.test_run_id,
        requirement_id=defect.requirement_id, assigned_to=defect.assigned_to,
        duplicate_of=defect.duplicate_of,
    )

    return crud_defect_management.create_defect_management(
        db=db,
        defect=defect,
        project_id=project_id,
        reported_by=current_user.id
    )

@router.put("/projects/{project_id}/defects-management/{defect_id}", response_model=schemas.DefectManagement)
def update_defect_management(
    project_id: int,
    defect_id: int,
    defect_update: schemas.DefectManagementUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Update defect with change tracking"""
    # Check project access and write permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "write", project_id, db):
        raise HTTPException(status_code=403, detail="Write permission required")
    
    # Get existing defect for change tracking
    existing_defect = crud_defect_management.get_defect_management_detail(db, defect_id=defect_id)
    if not existing_defect or existing_defect.project_id != project_id:
        raise HTTPException(status_code=404, detail="Defect not found")

    update_data = defect_update.model_dump(exclude_unset=True)
    if (
        update_data.get("status") == models.DefectStatus.CLOSED
        and existing_defect.status != models.DefectStatus.CLOSED
        and not str(update_data.get("resolution", existing_defect.resolution) or "").strip()
    ):
        raise HTTPException(status_code=409, detail="Cannot close a defect without recording a resolution.")
    _validate_management_links(
        db, project_id,
        test_case_id=update_data.get("test_case_id", existing_defect.test_case_id),
        test_run_id=update_data.get("test_run_id", existing_defect.test_run_id),
        requirement_id=update_data.get("requirement_id", existing_defect.requirement_id),
        assigned_to=update_data.get("assigned_to", existing_defect.assigned_to),
        duplicate_of=update_data.get("duplicate_of", existing_defect.duplicate_of),
        defect_id=defect_id,
    )

    # Update defect with history tracking
    updated_defect = crud_defect_management.update_defect_management(
        db=db,
        defect_id=defect_id,
        defect_update=defect_update,
        updated_by=current_user.id
    )
    
    return updated_defect

@router.delete("/projects/{project_id}/defects-management/{defect_id}")
def delete_defect_management(
    project_id: int,
    defect_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Delete a defect"""
    # Check project access and delete permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "delete", project_id, db):
        raise HTTPException(status_code=403, detail="Delete permission required")

    # The permission above is for the URL's project, but the delete acts on a
    # global defect_id. Resolve the defect first so a caller cannot delete a
    # defect belonging to another project (and take its comments, attachments
    # and history with it) by pairing their own project with a guessed id.
    _get_project_defect_or_404(db, project_id, defect_id)

    success = crud_defect_management.delete_defect_management(db, defect_id=defect_id)
    if not success:
        raise HTTPException(status_code=404, detail="Defect not found")

    # Remove attachment files (DB cascade does not touch the filesystem).
    import shutil as _shutil
    _dir = pathlib.Path("uploads/defects").resolve() / str(defect_id)
    try:
        _dir.relative_to(pathlib.Path("uploads/defects").resolve())
        _shutil.rmtree(_dir, ignore_errors=True)
    except ValueError:
        pass

    return {"message": "Defect deleted successfully"}

# Defect Comments Endpoints

@router.get("/projects/{project_id}/defects-management/{defect_id}/comments", response_model=List[schemas.DefectComment])
def get_defect_comments(
    project_id: int,
    defect_id: int,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Get all comments for a defect"""
    # Check project access
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")

    # Ensure the defect belongs to this project
    _get_project_defect_or_404(db, project_id, defect_id)

    return crud_defect_management.get_defect_comments(db, defect_id=defect_id, skip=skip, limit=limit)

@router.post("/projects/{project_id}/defects-management/{defect_id}/comments", response_model=schemas.DefectComment)
def create_defect_comment(
    project_id: int,
    defect_id: int,
    comment: schemas.DefectCommentCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Add a comment to a defect"""
    # Check project access and write permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "write", project_id, db):
        raise HTTPException(status_code=403, detail="Write permission required")

    # Ensure the defect belongs to this project
    defect = _get_project_defect_or_404(db, project_id, defect_id)

    # Validate the parent (if any) and flatten replies to their thread root, so a
    # reply-to-a-reply still notifies the right author and stays one level deep —
    # mirrors the requirement comment thread model.
    parent_author_id: Optional[int] = None
    if comment.parent_id is not None:
        parent = db.query(models.DefectComment).filter(
            models.DefectComment.id == comment.parent_id,
            models.DefectComment.defect_id == defect_id,
        ).first()
        if parent is None:
            raise HTTPException(status_code=400, detail="Parent comment not found")
        parent_author_id = parent.user_id
        comment.parent_id = parent.parent_id or parent.id

    db_comment = crud_defect_management.create_defect_comment(
        db=db,
        comment=comment,
        defect_id=defect_id,
        user_id=current_user.id
    )

    _notify_defect_comment(db, defect, db_comment, current_user, parent_author_id)
    return db_comment

@router.put("/projects/{project_id}/defects-management/{defect_id}/comments/{comment_id}", response_model=schemas.DefectComment)
def update_defect_comment(
    project_id: int,
    defect_id: int,
    comment_id: int,
    comment_update: schemas.DefectCommentUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Update a comment"""
    # Check project access and write permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "write", project_id, db):
        raise HTTPException(status_code=403, detail="Write permission required")

    # Ensure the defect belongs to this project
    _get_project_defect_or_404(db, project_id, defect_id)

    return crud_defect_management.update_defect_comment(
        db=db,
        comment_id=comment_id,
        comment_update=comment_update,
        user_id=current_user.id
    )

@router.delete("/projects/{project_id}/defects-management/{defect_id}/comments/{comment_id}")
def delete_defect_comment(
    project_id: int,
    defect_id: int,
    comment_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Delete a comment"""
    # Check project access and delete permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "delete", project_id, db):
        raise HTTPException(status_code=403, detail="Delete permission required")

    # Ensure the defect belongs to this project
    _get_project_defect_or_404(db, project_id, defect_id)

    success = crud_defect_management.delete_defect_comment(db, comment_id=comment_id, user_id=current_user.id)
    if not success:
        raise HTTPException(status_code=404, detail="Comment not found or access denied")
    
    return {"message": "Comment deleted successfully"}

# Defect Attachments Endpoints

@router.get("/projects/{project_id}/defects-management/{defect_id}/attachments", response_model=List[schemas.DefectAttachment])
def get_defect_attachments(
    project_id: int,
    defect_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Get all attachments for a defect"""
    # Check project access
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")

    # Ensure the defect belongs to this project
    _get_project_defect_or_404(db, project_id, defect_id)

    return crud_defect_management.get_defect_attachments(db, defect_id=defect_id)

@router.post("/projects/{project_id}/defects-management/{defect_id}/attachments", response_model=schemas.DefectAttachment)
async def upload_defect_attachment(
    project_id: int,
    defect_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Upload an attachment to a defect"""
    # Check project access and write permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "write", project_id, db):
        raise HTTPException(status_code=403, detail="Write permission required")

    # Ensure the defect exists and belongs to this project before writing any file
    _get_project_defect_or_404(db, project_id, defect_id)

    # Validate file size (10MB limit)
    content = await validate_file_size(file, MAX_ATTACHMENT_SIZE, "Attachment")
    file_size = len(content)
    
    # Validate defect ID before using it in a filesystem path
    if defect_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid defect ID")
    safe_defect_id = str(defect_id)

    # Create upload directory if it doesn't exist
    base_upload_dir = pathlib.Path("uploads/defects").resolve()
    upload_dir_path = (base_upload_dir / safe_defect_id).resolve()
    try:
        upload_dir_path.relative_to(base_upload_dir)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid defect upload path")
    os.makedirs(upload_dir_path, exist_ok=True)
    
    # Sanitize the original filename to prevent path traversal
    try:
        sanitized_filename = sanitize_filename(file.filename)
    except ValueError as e:
        raise HTTPException(status_code=400, detail="Invalid filename")
    
    # Allowlist extensions — never store active content (html/svg/executables).
    file_extension = os.path.splitext(sanitized_filename)[1].lower()
    allowed_extensions = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".txt", ".log", ".csv", ".md", ".json", ".zip"}
    if file_extension not in allowed_extensions:
        raise HTTPException(status_code=400, detail="Attachment file type is not allowed")
    unique_filename = f"{uuid.uuid4()}{file_extension}"
    file_path = str(upload_dir_path / unique_filename)

    with open(file_path, "wb") as buffer:
        buffer.write(content)

    try:
        attachment = crud_defect_management.create_defect_attachment(
            db=db,
            defect_id=defect_id,
            filename=file.filename,
            file_path=file_path,
            file_size=file_size,
            mime_type=file.content_type,
            uploaded_by=current_user.id
        )
    except Exception:
        # DB insert failed after writing — remove the orphaned file.
        try:
            os.unlink(file_path)
        except OSError:
            pass
        raise

    return attachment

@router.delete("/projects/{project_id}/defects-management/{defect_id}/attachments/{attachment_id}")
def delete_defect_attachment(
    project_id: int,
    defect_id: int,
    attachment_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Delete an attachment"""
    # Check project access and delete permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "delete", project_id, db):
        raise HTTPException(status_code=403, detail="Delete permission required")

    # Ensure the defect belongs to this project
    _get_project_defect_or_404(db, project_id, defect_id)

    # Get attachment info for file deletion
    attachment = crud_defect_management.get_defect_attachment(db, attachment_id=attachment_id)
    if not attachment:
        raise HTTPException(status_code=404, detail="Attachment not found")
    
    # Verify attachment belongs to the correct defect
    if attachment.defect_id != defect_id:
        raise HTTPException(status_code=404, detail="Attachment not found")
    
    # Validate file path is within allowed uploads directory to prevent path traversal
    allowed_base_dir = "uploads"
    if not validate_file_path(attachment.file_path, allowed_base_dir):
        raise HTTPException(status_code=403, detail="Invalid file path")
    
    # Delete file from filesystem
    if os.path.exists(attachment.file_path):
        try:
            os.remove(attachment.file_path)
        except OSError as e:
            raise HTTPException(status_code=500, detail="Failed to delete file")
    
    # Delete database record
    success = crud_defect_management.delete_defect_attachment(db, attachment_id=attachment_id)
    if not success:
        raise HTTPException(status_code=404, detail="Attachment not found")
    
    return {"message": "Attachment deleted successfully"}

# Defect History Endpoints

@router.get("/projects/{project_id}/defects-management/{defect_id}/history", response_model=List[schemas.DefectHistory])
def get_defect_history(
    project_id: int,
    defect_id: int,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Get change history for a defect"""
    # Check project access
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")

    # Ensure the defect belongs to this project
    _get_project_defect_or_404(db, project_id, defect_id)

    return crud_defect_management.get_defect_history(db, defect_id=defect_id, skip=skip, limit=limit)

# Issue Tracker Integrations Endpoints

@router.get("/projects/{project_id}/issue-tracker-integrations", response_model=List[schemas.IssueTrackerIntegration])
def get_issue_tracker_integrations(
    project_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Get all issue tracker integrations for a project"""
    # Check project access
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    return crud_defect_management.get_issue_tracker_integrations(db, project_id=project_id)

@router.post("/projects/{project_id}/issue-tracker-integrations", response_model=schemas.IssueTrackerIntegration)
def create_issue_tracker_integration(
    project_id: int,
    integration: schemas.IssueTrackerIntegrationCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Create a new issue tracker integration"""
    # Check project access and manage permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "manage_projects", project_id, db):
        raise HTTPException(status_code=403, detail="Manage projects permission required")
    
    try:
        return crud_defect_management.create_issue_tracker_integration(
            db=db,
            integration=integration,
            project_id=project_id,
            created_by=current_user.id
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))

@router.put("/projects/{project_id}/issue-tracker-integrations/{integration_id}", response_model=schemas.IssueTrackerIntegration)
def update_issue_tracker_integration(
    project_id: int,
    integration_id: int,
    integration_update: schemas.IssueTrackerIntegrationUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Update an issue tracker integration"""
    # Check project access and manage permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "manage_projects", project_id, db):
        raise HTTPException(status_code=403, detail="Manage projects permission required")

    # Ensure the integration belongs to this project
    _get_project_integration_or_404(db, project_id, integration_id)

    try:
        return crud_defect_management.update_issue_tracker_integration(
            db=db,
            integration_id=integration_id,
            integration_update=integration_update
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))

@router.delete("/projects/{project_id}/issue-tracker-integrations/{integration_id}")
def delete_issue_tracker_integration(
    project_id: int,
    integration_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Delete an issue tracker integration"""
    # Check project access and manage permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "manage_projects", project_id, db):
        raise HTTPException(status_code=403, detail="Manage projects permission required")

    # Ensure the integration belongs to this project
    _get_project_integration_or_404(db, project_id, integration_id)

    success = crud_defect_management.delete_issue_tracker_integration(db, integration_id=integration_id)
    if not success:
        raise HTTPException(status_code=404, detail="Integration not found")
    
    return {"message": "Integration deleted successfully"}

@router.post("/projects/{project_id}/issue-tracker-integrations/{integration_id}/test-connection")
def test_issue_tracker_connection(
    project_id: int,
    integration_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Test connection to an issue tracker integration"""
    # Check project access and manage permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "manage_projects", project_id, db):
        raise HTTPException(status_code=403, detail="Manage projects permission required")

    # Get integration, ensuring it belongs to this project
    integration = _get_project_integration_or_404(db, project_id, integration_id)

    # Use sync service to test connection
    from app.sync_service import SyncService
    
    integration_dict = {
        'tracker_type': integration.tracker_type,
        'api_url': integration.api_url,
        'api_token': integration.api_token,  # This will be decrypted by the model
        'username': integration.username,
        'project_key': integration.project_key
    }

    result = SyncService.test_connection(integration_dict)
    # Persist the outcome so the card badge reflects reality instead of
    # staying "not_synced" forever.
    integration.sync_status = 'synced' if result.get('success') else 'error'
    integration.sync_error = None if result.get('success') else (result.get('message') or 'Connection test failed')
    db.commit()
    return result

@router.post("/projects/{project_id}/issue-tracker-integrations/test-connection")
def test_issue_tracker_connection_draft(
    project_id: int,
    payload: schemas.IssueTrackerDraftTest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Test connection with unsaved form values (no integration is persisted)."""
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    if not has_permission(current_user, "manage_projects", project_id, db):
        raise HTTPException(status_code=403, detail="Manage projects permission required")

    api_token = payload.api_token.strip() if payload.api_token else None
    if not api_token and payload.integration_id:
        existing = _get_project_integration_or_404(db, project_id, payload.integration_id)
        api_token = existing.api_token
    if not api_token:
        raise HTTPException(status_code=400, detail="API token is required to test the connection")

    from app.sync_service import SyncService
    return SyncService.test_connection({
        'tracker_type': payload.tracker_type,
        'api_url': payload.api_url,
        'api_token': api_token,
        'username': payload.username,
        'project_key': payload.project_key,
    })


@router.post("/projects/{project_id}/defects-management/{defect_id}/sync-with-external")
def sync_defect_with_external(
    project_id: int,
    defect_id: int,
    sync_data: schemas.DefectSyncRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Sync a defect with external issue tracker"""
    # Check project access and write permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "write", project_id, db):
        raise HTTPException(status_code=403, detail="Write permission required")
    
    # Get defect, ensuring it belongs to this project
    defect = _get_project_defect_or_404(db, project_id, defect_id)

    # Get integration, ensuring it belongs to this project (it holds API credentials)
    integration = crud_defect_management.get_issue_tracker_integration(db, integration_id=sync_data.integration_id)
    if not integration or integration.project_id != project_id:
        raise HTTPException(status_code=404, detail="Integration not found")

    # Check if integration is active
    if not integration.is_active:
        raise HTTPException(status_code=400, detail="Integration is inactive. Please activate it first.")

    # Manual defect sync pushes data out; import-only integrations must not export.
    if (integration.sync_direction or "bidirectional").lower() == "import":
        raise HTTPException(status_code=400, detail="Integration is import-only; defect sync is not allowed.")

    # Check for duplicate sync (if already synced and action is create)
    if sync_data.action == 'create' and defect.external_issue_id:
        return {
            "success": False,
            "message": "Defect already synced with external tracker. Use update action instead.",
            "issue_id": defect.external_issue_id,
            "issue_url": defect.external_issue_url
        }
    
    # Validate project key format
    if integration.project_key:
        project_key = integration.project_key
        
        # Validate based on tracker type
        if integration.tracker_type.lower() == 'github':
            if '/' not in project_key:
                raise HTTPException(status_code=400, detail="GitHub project key must be in format 'owner/repo'")
        elif integration.tracker_type.lower() == 'gitlab':
            if '/' not in project_key:
                raise HTTPException(status_code=400, detail="GitLab project key must be in format 'namespace/project'")
        elif integration.tracker_type.lower() == 'azure-devops':
            if '/' not in project_key:
                raise HTTPException(status_code=400, detail="Azure DevOps project key must be in format 'organization/project'")
        elif integration.tracker_type.lower() == 'asana':
            if '/' not in project_key:
                raise HTTPException(status_code=400, detail="Asana project key must be in format 'workspace_id/project_id'")
        elif integration.tracker_type.lower() == 'linear':
            if not project_key:
                raise HTTPException(status_code=400, detail="Linear project key must be a valid team key")
        elif integration.tracker_type.lower() == 'jira':
            if not project_key:
                raise HTTPException(status_code=400, detail="Jira project key must be a valid project key")
    
    # Use sync service to sync defect
    from app.sync_service import SyncService
    import logging
    
    logger = logging.getLogger(__name__)
    
    # Log sync attempt for audit
    logger.info(f"Sync attempt: User {current_user.id} syncing defect {defect.defect_id} with {integration.tracker_type} integration {integration.id}")
    
    try:
        app_name_setting = crud.get_system_setting(db, key="app_name")
        app_name = app_name_setting.value.strip() if app_name_setting and app_name_setting.value else "TestMona"

        defect_dict = {
            'defect_id': defect.defect_id,
            'app_name': app_name,
            'title': defect.title,
            'description': defect.description,
            'severity': defect.severity.value if hasattr(defect.severity, 'value') else defect.severity,
            'priority': defect.priority.value if hasattr(defect.priority, 'value') else defect.priority,
            'status': defect.status.value if hasattr(defect.status, 'value') else defect.status,
            'steps_to_reproduce': defect.steps_to_reproduce,
            'expected_result': defect.expected_result,
            'actual_result': defect.actual_result,
            'environment': defect.environment,
            'browser_info': defect.browser_info,
            'root_cause': defect.root_cause,
            'tags': defect.tags,
            'external_issue_id': defect.external_issue_id,
            'external_issue_url': defect.external_issue_url
        }
        
        integration_dict = {
            'id': integration.id,
            'tracker_type': integration.tracker_type,
            'api_url': integration.api_url,
            'api_token': integration.api_token,
            'username': integration.username,
            'project_key': integration.project_key,
            'name': integration.name
        }
        
        result = SyncService.sync_defect_to_external(defect_dict, integration_dict, action=sync_data.action or 'create')
        
        # Log sync result
        if result.get('success'):
            logger.info(f"Sync success: Defect {defect.defect_id} synced successfully. Issue ID: {result.get('issue_id')}")
        else:
            logger.error(f"Sync failure: Defect {defect.defect_id} sync failed. Error: {result.get('message')}")
        
        # Only a successful sync may overwrite the external link; a failure
        # keeps the previous link and marks the defect/integration as errored.
        if result.get('success'):
            if result.get('issue_id'):
                defect.external_issue_id = result.get('issue_id')
            if result.get('issue_url'):
                defect.external_issue_url = result.get('issue_url')
            defect.external_sync_status = 'synced'
            from datetime import datetime, UTC
            defect.external_last_sync = datetime.now(UTC)
            integration.sync_status = 'synced'
            integration.last_sync = defect.external_last_sync
            integration.sync_error = None
        else:
            defect.external_sync_status = 'error'
            integration.sync_status = 'error'
            integration.sync_error = result.get('message') or 'Sync failed'
        db.commit()

        return result

    except Exception as e:
        logger.error(f"Sync error: {str(e)}")
        # Update defect sync status to error (keep any existing external link)
        defect.external_sync_status = 'error'
        integration.sync_status = 'error'
        integration.sync_error = str(e)
        db.commit()

        return {"success": False, "message": str(e)}

# Defect Templates Endpoints

@router.get("/projects/{project_id}/defect-templates", response_model=List[schemas.DefectTemplate])
def get_defect_templates(
    project_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Get all defect templates for a project"""
    # Check project access
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    return crud_defect_management.get_defect_templates(db, project_id=project_id)

@router.post("/projects/{project_id}/defect-templates", response_model=schemas.DefectTemplate)
def create_defect_template(
    project_id: int,
    template: schemas.DefectTemplateCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Create a new defect template"""
    # Check project access and write permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "write", project_id, db):
        raise HTTPException(status_code=403, detail="Write permission required")
    
    return crud_defect_management.create_defect_template(
        db=db,
        template=template,
        project_id=project_id,
        created_by=current_user.id
    )

@router.put("/projects/{project_id}/defect-templates/{template_id}", response_model=schemas.DefectTemplate)
def update_defect_template(
    project_id: int,
    template_id: int,
    template_update: schemas.DefectTemplateUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Update a defect template"""
    # Check project access and write permission
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")
    
    if not has_permission(current_user, "write", project_id, db):
        raise HTTPException(status_code=403, detail="Write permission required")

    # Ensure the template belongs to this project
    _get_project_template_or_404(db, project_id, template_id)

    return crud_defect_management.update_defect_template(
        db=db,
        template_id=template_id,
        template_update=template_update
    )

@router.delete("/projects/{project_id}/defect-templates/{template_id}")
def delete_defect_template(
    project_id: int,
    template_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_active_user)
):
    """Delete a defect template"""
    # Check project access. Defect templates are reusable project config (like
    # field/test-type definitions), so deletion is a manager+ action even though
    # testers can create/edit them.
    if not has_permission(current_user, "view", project_id, db):
        raise HTTPException(status_code=403, detail="Access denied")

    if not has_permission(current_user, "manage_projects", project_id, db):
        raise HTTPException(status_code=403, detail="Manage projects permission required")

    # Ensure the template belongs to this project
    _get_project_template_or_404(db, project_id, template_id)

    success = crud_defect_management.delete_defect_template(db, template_id=template_id)
    if not success:
        raise HTTPException(status_code=404, detail="Template not found")
    
    return {"message": "Template deleted successfully"}

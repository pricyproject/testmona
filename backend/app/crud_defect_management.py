import logging
from typing import List, Optional, Dict, Any
from sqlalchemy.orm import Session
from sqlalchemy import and_, or_, desc, func
from app import models, schemas
from datetime import datetime, UTC
import requests
import json
import re
from urllib.parse import urlparse
import ipaddress
import socket


logger = logging.getLogger(__name__)


def is_safe_url(url: str) -> bool:
    """
    Validate URL to prevent SSRF attacks.
    Only allows http/https to public IPs.
    Blocks localhost, private IPs, and internal networks.
    """
    try:
        parsed = urlparse(url)
        
        # Only allow http and https
        if parsed.scheme not in ['http', 'https']:
            return False
        
        # Must have a hostname
        if not parsed.hostname:
            return False
        
        # Block localhost variants
        hostname = parsed.hostname.lower()
        if hostname in ['localhost', '127.0.0.1', '::1', '0.0.0.0']:
            return False
        
        # Block private IP ranges
        try:
            ip = ipaddress.ip_address(hostname)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                return False
        except ValueError:
            # Not an IP address, check hostname
            pass
        
        # Resolve the hostname: a public name pointing at a private/loopback
        # address must not bypass the literal-IP check above.
        try:
            for _info in socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM):
                _ip = ipaddress.ip_address(_info[4][0])
                if _ip.is_private or _ip.is_loopback or _ip.is_link_local or _ip.is_reserved or _ip.is_multicast or _ip.is_unspecified:
                    return False
        except Exception:
            pass

        # Block metadata services
        if 'metadata' in hostname or '169.254.169.254' in url:
            return False
        
        # Block internal network hostnames
        internal_patterns = [
            r'.*\.local$',
            r'.*\.internal$',
            r'.*\.corp$',
            r'.*\.private$',
        ]
        for pattern in internal_patterns:
            if re.match(pattern, hostname):
                return False
        
        return True
    except Exception:
        return False

# Import existing CRUD functions for project access
from app import crud

# Defect Management CRUD Functions

def get_defects_management(
    db: Session,
    project_id: int,
    skip: int = 0,
    limit: int = 100,
    status: Optional[str] = None,
    severity: Optional[str] = None,
    priority: Optional[str] = None,
    assigned_to: Optional[int] = None,
    search: Optional[str] = None
):
    """Get defects with advanced filtering"""
    query = db.query(models.Defect).filter(models.Defect.project_id == project_id)
    
    def _enum_filter(column, raw, enum_cls):
        coerced = next(
            (e for e in enum_cls if raw.strip().upper() in (e.name, e.value.upper())),
            None,
        )
        return column == coerced if coerced else column == "__no_match__"

    # Apply filters
    if status:
        query = query.filter(_enum_filter(models.Defect.status, status, models.DefectStatus))
    if severity:
        query = query.filter(_enum_filter(models.Defect.severity, severity, models.DefectSeverity))
    if priority:
        query = query.filter(_enum_filter(models.Defect.priority, priority, models.DefectPriority))
    if assigned_to is not None:
        query = query.filter(models.Defect.assigned_to == assigned_to)
    if search:
        # Escape SQL wildcard characters to prevent SQL injection
        escaped_search = search.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        search_filter = or_(
            models.Defect.title.ilike(f"%{escaped_search}%", escape='\\'),
            models.Defect.description.ilike(f"%{escaped_search}%", escape='\\'),
            models.Defect.defect_id.ilike(f"%{escaped_search}%", escape='\\'),
            models.Defect.tags.ilike(f"%{escaped_search}%", escape='\\')
        )
        query = query.filter(search_filter)
    
    # Order by created_at desc and apply pagination
    return query.order_by(desc(models.Defect.created_at)).offset(skip).limit(limit).all()


def get_defect_management_detail(db: Session, defect_id: int):
    """Get defect with all related data"""
    defect = db.query(models.Defect).filter(models.Defect.id == defect_id).first()
    return defect


def create_defect_management(
    db: Session,
    defect: schemas.DefectManagementCreate,
    project_id: int,
    reported_by: int,
):
    """Create a new defect.

    Numbering is owned centrally by the ``before_insert`` listener in
    ``services/sequence_service.py``: it allocates ``project_seq`` (race-safe via
    a per-project row lock) and derives ``defect_id`` from it as
    ``P{project_id}-DEF-{seq:03d}`` — so the URL number and the DEF- badge can
    never diverge, and every create path (CRUD, import, sync, AI) numbers
    identically. We no longer recompute the max defect number here (the old
    full-table ``SELECT ... FOR UPDATE`` was a second, divergent source of truth
    and a no-op on SQLite). A caller-supplied ``defect_id`` is still honoured by
    the listener.
    """
    try:
        defect_data = defect.model_dump()
        # Sync identity/status are server-owned; never honour client values.
        defect_data["external_issue_id"] = None
        defect_data["external_sync_status"] = "not_synced"
        db_defect = models.Defect(
            **defect_data,
            project_id=project_id,
            reported_by=reported_by,
        )
        db.add(db_defect)
        db.commit()
        db.refresh(db_defect)

        # Create history entry for creation
        history = models.DefectHistory(
            defect_id=db_defect.id,
            user_id=reported_by,
            field_name="status",
            old_value=None,
            new_value=defect.status.value if defect.status else "open",
            change_reason="Initial defect creation"
        )
        db.add(history)
        db.commit()

        return db_defect
    except Exception:
        db.rollback()
        raise


# Defect statuses that represent a closed/done state on the external tracker.
CLOSING_DEFECT_STATUSES = {
    models.DefectStatus.FIXED,
    models.DefectStatus.CLOSED,
    models.DefectStatus.REJECTED,
}

# Defect status -> Jira transition target name.
JIRA_STATUS_MAPPING = {
    models.DefectStatus.OPEN: "Open",
    models.DefectStatus.IN_PROGRESS: "In Progress",
    models.DefectStatus.FIXED: "Done",
    models.DefectStatus.CLOSED: "Done",
    models.DefectStatus.REJECTED: "Done",
    models.DefectStatus.REOPENED: "Reopened",
}


def _infer_tracker_type(defect: models.Defect) -> Optional[str]:
    """Infer the external tracker type from the defect's external issue URL."""
    url = (defect.external_issue_url or "").lower()
    if "github" in url:
        return "github"
    if "gitlab" in url:
        return "gitlab"
    if "/browse/" in url or "jira" in url or "atlassian" in url:
        return "jira"
    if "visualstudio.com" in url or "dev.azure" in url:
        return "azure-devops"
    if "linear.app" in url:
        return "linear"
    if "asana.com" in url:
        return "asana"
    return None


def _select_integration_for_defect(db: Session, defect: models.Defect):
    """Pick the integration that owns this defect's external issue.

    A project can have several integrations (e.g. Jira + GitHub). The defect
    doesn't store which one created its external issue, so match by the tracker
    type inferred from ``external_issue_url``; fall back to the sole integration
    when there's only one.
    """
    integrations = db.query(models.IssueTrackerIntegration).filter(
        models.IssueTrackerIntegration.project_id == defect.project_id,
        models.IssueTrackerIntegration.is_active == True,  # noqa: E712
    ).all()
    if not integrations:
        return None
    if len(integrations) == 1:
        return integrations[0]

    inferred = _infer_tracker_type(defect)
    if inferred:
        match = next(
            (i for i in integrations if (i.tracker_type or "").lower() == inferred),
            None,
        )
        if match:
            return match
    # Ambiguous: don't risk pushing a Jira key to GitHub (or vice versa).
    logger.warning(
        f"Could not determine integration for defect {defect.id}; "
        f"skipping auto-sync ({len(integrations)} integrations, no URL match)"
    )
    return None


def _sync_jira_status(defect: models.Defect, integration: models.IssueTrackerIntegration, status: str) -> bool:
    """Sync defect status to Jira. Returns True when the defect was mutated."""
    try:
        if not is_safe_url(integration.api_url):
            raise ValueError("Invalid or unsafe URL configuration")

        headers = {
            "Authorization": f"Bearer {integration.api_token}",
            "Content-Type": "application/json"
        }

        # Get available transitions
        transitions_response = requests.get(
            f"{integration.api_url.rstrip('/')}/rest/api/3/issue/{defect.external_issue_id}/transitions",
            headers=headers,
            timeout=10, allow_redirects=False
        )

        if transitions_response.status_code != 200:
            logger.warning(f"Could not fetch transitions for Jira issue {defect.external_issue_id}")
            return False

        transitions = transitions_response.json().get("transitions", [])
        target_transition = next((t for t in transitions if t.get("to", {}).get("name") == status), None)

        if not target_transition:
            logger.warning(f"No transition found to status {status} for Jira issue {defect.external_issue_id}")
            return False

        # Perform the transition
        response = requests.post(
            f"{integration.api_url.rstrip('/')}/rest/api/3/issue/{defect.external_issue_id}/transitions",
            headers=headers,
            json={"transition": {"id": target_transition.get("id")}},
            timeout=30, allow_redirects=False
        )

        if response.status_code in (200, 204):
            defect.external_sync_status = "synced"
            defect.external_last_sync = datetime.now(UTC)
            logger.info(f"Synced Jira issue {defect.external_issue_id} status to {status}")
            return True

        logger.warning(f"Failed to sync Jira status: {response.text}")
        return False

    except Exception as e:
        logger.error(f"Error syncing Jira status: {e}")
        return False


def _sync_github_status(defect: models.Defect, integration: models.IssueTrackerIntegration, defect_status) -> bool:
    """Sync defect status to GitHub. Returns True when the defect was mutated.

    GitHub issues only have open/closed states, so map the defect status to one
    of those rather than to a free-form status name.
    """
    try:
        if not is_safe_url(integration.api_url):
            raise ValueError("Invalid or unsafe URL configuration")

        headers = {
            "Authorization": f"token {integration.api_token}",
            "Accept": "application/vnd.github.v3+json"
        }

        github_state = "closed" if defect_status in CLOSING_DEFECT_STATUSES else "open"

        if "/" not in (integration.project_key or ""):
            logger.warning("GitHub integration project_key must be 'owner/repo' for status sync")
            return False
        repo_path = "/".join(part.strip() for part in integration.project_key.split("/", 1))

        # Update the GitHub issue
        response = requests.patch(
            f"{integration.api_url.rstrip('/')}/repos/{repo_path}/issues/{defect.external_issue_id}",
            headers=headers,
            json={"state": github_state},
            timeout=30, allow_redirects=False
        )

        if response.status_code == 200:
            defect.external_sync_status = "synced"
            defect.external_last_sync = datetime.now(UTC)
            logger.info(f"Synced GitHub issue {defect.external_issue_id} status to {github_state}")
            return True

        logger.warning(f"Failed to sync GitHub status: {response.text}")
        return False

    except Exception as e:
        logger.error(f"Error syncing GitHub status: {e}")
        return False


def _sync_defect_status_to_external(db: Session, defect: models.Defect):
    """Auto-sync defect status to external issue tracker when status changes locally."""
    if not defect.external_issue_id:
        return

    try:
        integration = _select_integration_for_defect(db, defect)
        if not integration:
            return

        # Import-only integrations never receive outbound status pushes.
        if (integration.sync_direction or "bidirectional").lower() == "import":
            return

        external_status = JIRA_STATUS_MAPPING.get(
            defect.status,
            str(defect.status.value if hasattr(defect.status, "value") else defect.status),
        )

        synced = False
        if integration.tracker_type.lower() == "jira":
            synced = _sync_jira_status(defect, integration, external_status)
        elif integration.tracker_type.lower() == "github":
            synced = _sync_github_status(defect, integration, defect.status)

        # Persist the outcome — helpers only mutate on success, so record the
        # failure here instead of leaving a stale "synced" status.
        if synced:
            integration.sync_status = "synced"
            integration.last_sync = datetime.now(UTC)
            integration.sync_error = None
            db.commit()
        else:
            defect.external_sync_status = "error"
            integration.sync_status = "error"
            integration.sync_error = "Status sync to external tracker failed; see server logs"
            db.commit()

    except Exception as e:
        logger.error(f"Failed to sync defect {defect.id} status to external tracker: {e}")


def update_defect_management(
    db: Session,
    defect_id: int,
    defect_update: schemas.DefectManagementUpdate,
    updated_by: int
):
    """Update defect with change tracking"""
    db_defect = db.query(models.Defect).filter(models.Defect.id == defect_id).first()
    if not db_defect:
        return None

    # Track changes for history
    update_data = defect_update.model_dump(exclude_unset=True)
    for server_owned in ("external_issue_id", "external_sync_status", "project_id", "project_seq", "defect_id"):
        update_data.pop(server_owned, None)
    status_changed = False
    for field_name, new_value in update_data.items():
        old_value = getattr(db_defect, field_name)
        if field_name == "status" and old_value != new_value:
            status_changed = True

        # Only track if value actually changed
        if old_value != new_value:
            # Convert enum values to strings for storage
            if hasattr(old_value, 'value'):
                old_value_str = old_value.value
            else:
                old_value_str = str(old_value) if old_value is not None else None

            if hasattr(new_value, 'value'):
                new_value_str = new_value.value
            else:
                new_value_str = str(new_value) if new_value is not None else None

            # Create history entry
            history = models.DefectHistory(
                defect_id=defect_id,
                user_id=updated_by,
                field_name=field_name,
                old_value=old_value_str,
                new_value=new_value_str,
                change_reason=f"Updated {field_name}"
            )
            db.add(history)

            # Update the field
            setattr(db_defect, field_name, new_value)

    db_defect.updated_at = datetime.now(UTC)
    db.commit()
    db.refresh(db_defect)

    # Lifecycle sync: a status change means every linked execution result
    # should be re-verified.
    if status_changed:
        from app import crud
        crud.flag_linked_results_for_retest(db, defect_id)
        # Auto-sync defect status to external issue tracker
        _sync_defect_status_to_external(db, db_defect)

    return db_defect


def delete_defect_management(db: Session, defect_id: int):
    """Delete a defect"""
    db_defect = db.query(models.Defect).filter(models.Defect.id == defect_id).first()
    if db_defect:
        db.delete(db_defect)
        db.commit()
        return True
    return False


# Defect Comments CRUD Functions

def get_defect_comments(db: Session, defect_id: int, skip: int = 0, limit: int = 100):
    """Get comments for a defect"""
    return db.query(models.DefectComment).filter(
        models.DefectComment.defect_id == defect_id
    ).order_by(desc(models.DefectComment.created_at)).offset(skip).limit(limit).all()


def create_defect_comment(
    db: Session,
    comment: schemas.DefectCommentCreate,
    defect_id: int,
    user_id: int
):
    """Create a new comment"""
    db_comment = models.DefectComment(
        **comment.model_dump(),
        defect_id=defect_id,
        user_id=user_id
    )
    db.add(db_comment)
    db.commit()
    db.refresh(db_comment)
    return db_comment


def update_defect_comment(
    db: Session,
    comment_id: int,
    comment_update: schemas.DefectCommentUpdate,
    user_id: int
):
    """Update a comment"""
    db_comment = db.query(models.DefectComment).filter(
        models.DefectComment.id == comment_id,
        models.DefectComment.user_id == user_id
    ).first()
    
    if db_comment:
        update_data = comment_update.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(db_comment, field, value)
        
        db_comment.updated_at = datetime.now(UTC)
        db.commit()
        db.refresh(db_comment)
    
    return db_comment


def delete_defect_comment(db: Session, comment_id: int, user_id: int):
    """Delete a comment"""
    db_comment = db.query(models.DefectComment).filter(
        models.DefectComment.id == comment_id,
        models.DefectComment.user_id == user_id
    ).first()
    
    if db_comment:
        db.delete(db_comment)
        db.commit()
        return True
    return False


# Defect Attachments CRUD Functions

def get_defect_attachments(db: Session, defect_id: int):
    """Get attachments for a defect"""
    return db.query(models.DefectAttachment).filter(
        models.DefectAttachment.defect_id == defect_id
    ).order_by(desc(models.DefectAttachment.uploaded_at)).all()


def create_defect_attachment(
    db: Session,
    defect_id: int,
    filename: str,
    file_path: str,
    file_size: int,
    mime_type: str,
    uploaded_by: int
):
    """Create a new attachment record"""
    db_attachment = models.DefectAttachment(
        defect_id=defect_id,
        filename=filename,
        file_path=file_path,
        file_size=file_size,
        mime_type=mime_type,
        uploaded_by=uploaded_by
    )
    db.add(db_attachment)
    db.commit()
    db.refresh(db_attachment)
    return db_attachment


def get_defect_attachment(db: Session, attachment_id: int):
    """Get a specific attachment"""
    return db.query(models.DefectAttachment).filter(
        models.DefectAttachment.id == attachment_id
    ).first()


def delete_defect_attachment(db: Session, attachment_id: int):
    """Delete an attachment"""
    db_attachment = db.query(models.DefectAttachment).filter(
        models.DefectAttachment.id == attachment_id
    ).first()
    
    if db_attachment:
        db.delete(db_attachment)
        db.commit()
        return True
    return False


# Defect History CRUD Functions

def get_defect_history(db: Session, defect_id: int, skip: int = 0, limit: int = 100):
    """Get change history for a defect"""
    return db.query(models.DefectHistory).filter(
        models.DefectHistory.defect_id == defect_id
    ).order_by(desc(models.DefectHistory.created_at)).offset(skip).limit(limit).all()


# Issue Tracker Integrations CRUD Functions

def get_issue_tracker_integrations(db: Session, project_id: int):
    """Get all integrations for a project"""
    return db.query(models.IssueTrackerIntegration).filter(
        models.IssueTrackerIntegration.project_id == project_id
    ).all()


def _assert_no_duplicate_integration(db: Session, project_id: int, tracker_type: str, api_url: str, project_key: Optional[str], exclude_id: Optional[int] = None):
    query = db.query(models.IssueTrackerIntegration).filter(
        models.IssueTrackerIntegration.project_id == project_id,
        models.IssueTrackerIntegration.tracker_type == (tracker_type or "").lower(),
        models.IssueTrackerIntegration.api_url == (api_url or "").rstrip("/"),
        models.IssueTrackerIntegration.project_key == (project_key or ""),
    )
    if exclude_id is not None:
        query = query.filter(models.IssueTrackerIntegration.id != exclude_id)
    if query.first():
        raise ValueError("An integration with the same tracker, URL and project key already exists for this project")


def create_issue_tracker_integration(
    db: Session,
    integration: schemas.IssueTrackerIntegrationCreate,
    project_id: int,
    created_by: int
):
    """Create a new integration"""
    _assert_no_duplicate_integration(db, project_id, integration.tracker_type, integration.api_url, integration.project_key)
    db_integration = models.IssueTrackerIntegration(
        **integration.model_dump(),
        project_id=project_id,
        created_by=created_by
    )
    db.add(db_integration)
    db.commit()
    db.refresh(db_integration)
    return db_integration


def update_issue_tracker_integration(
    db: Session,
    integration_id: int,
    integration_update: schemas.IssueTrackerIntegrationUpdate
):
    """Update an integration"""
    db_integration = db.query(models.IssueTrackerIntegration).filter(
        models.IssueTrackerIntegration.id == integration_id
    ).first()
    
    if db_integration:
        update_data = integration_update.model_dump(exclude_unset=True)
        # Validate the *effective* tracker/project-key combination (a partial
        # update may change only one of them).
        effective_tracker = (update_data.get("tracker_type") or db_integration.tracker_type or "").lower()
        effective_key = update_data.get("project_key", db_integration.project_key)
        try:
            from app.schema_modules.defects import _validate_project_key
            _validate_project_key(effective_tracker, effective_key)
        except ValueError as exc:
            db.rollback()
            raise ValueError(str(exc)) from exc
        for field, value in update_data.items():
            # Blank token on update means "keep the stored credential".
            if field == "api_token" and not value:
                continue
            setattr(db_integration, field, value)

        try:
            _assert_no_duplicate_integration(
                db, db_integration.project_id, db_integration.tracker_type,
                db_integration.api_url, db_integration.project_key, exclude_id=db_integration.id,
            )
        except ValueError:
            db.rollback()
            raise

        db_integration.updated_at = datetime.now(UTC)
        db.commit()
        db.refresh(db_integration)
    
    return db_integration


def delete_issue_tracker_integration(db: Session, integration_id: int):
    """Delete an integration"""
    db_integration = db.query(models.IssueTrackerIntegration).filter(
        models.IssueTrackerIntegration.id == integration_id
    ).first()
    
    if db_integration:
        # Defects don't record which integration created their external issue;
        # clear links inferred to belong to this tracker so a later auto-sync
        # can't push them to a different tracker's integration.
        linked = db.query(models.Defect).filter(
            models.Defect.project_id == db_integration.project_id,
            models.Defect.external_issue_id.isnot(None),
        ).all()
        for defect in linked:
            if _infer_tracker_type(defect) == (db_integration.tracker_type or "").lower():
                defect.external_issue_id = None
                defect.external_issue_url = None
                defect.external_sync_status = "not_synced"
                defect.external_last_sync = None
        db.delete(db_integration)
        db.commit()
        return True
    return False


def test_issue_tracker_connection(db: Session, integration_id: int):
    """Test connection to an issue tracker"""
    integration = db.query(models.IssueTrackerIntegration).filter(
        models.IssueTrackerIntegration.id == integration_id
    ).first()
    
    if not integration:
        return {"success": False, "message": "Integration not found"}
    
    try:
        # Test connection based on tracker type
        if integration.tracker_type.lower() == "jira":
            return test_jira_connection(integration)
        elif integration.tracker_type.lower() == "github":
            return test_github_connection(integration)
        else:
            return {"success": False, "message": f"Unsupported tracker type: {integration.tracker_type}"}
    except Exception as e:
        return {"success": False, "message": f"Connection failed: {str(e)}"}


def test_jira_connection(integration: models.IssueTrackerIntegration):
    """Test Jira connection"""
    try:
        # Validate URL to prevent SSRF attacks
        if not is_safe_url(integration.api_url):
            return {
                "success": False,
                "message": "Invalid or unsafe URL configuration",
                "sync_status": "error"
            }
        
        headers = {
            "Authorization": f"Bearer {integration.api_token}",
            "Content-Type": "application/json"
        }
        
        # Test basic connectivity
        response = requests.get(
            f"{integration.api_url.rstrip('/')}/rest/api/3/myself",
            headers=headers,
            timeout=10, allow_redirects=False
        )
        
        if response.status_code == 200:
            # Test project access
            project_response = requests.get(
                f"{integration.api_url.rstrip('/')}/rest/api/3/project/{integration.project_key}",
                headers=headers,
                timeout=10, allow_redirects=False
            )
            
            if project_response.status_code == 200:
                return {
                    "success": True,
                    "message": "Connection successful",
                    "sync_status": "synced"
                }
            else:
                return {
                    "success": False,
                    "message": f"Project {integration.project_key} not found or accessible",
                    "sync_status": "error"
                }
        else:
            return {
                "success": False,
                "message": f"Authentication failed: {response.status_code}",
                "sync_status": "error"
            }
    except Exception as e:
        return {
            "success": False,
            "message": f"Connection error: {str(e)}",
            "sync_status": "error"
        }


def test_github_connection(integration: models.IssueTrackerIntegration):
    """Test GitHub connection"""
    try:
        # Validate URL to prevent SSRF attacks
        if not is_safe_url(integration.api_url):
            return {
                "success": False,
                "message": "Invalid or unsafe URL configuration",
                "sync_status": "error"
            }
        
        headers = {
            "Authorization": f"token {integration.api_token}",
            "Accept": "application/vnd.github.v3+json"
        }
        
        # Test basic connectivity
        response = requests.get(
            f"{integration.api_url.rstrip('/')}/user",
            headers=headers,
            timeout=10, allow_redirects=False
        )
        
        if response.status_code == 200:
            return {
                "success": True,
                "message": "Connection successful",
                "sync_status": "synced"
            }
        else:
            return {
                "success": False,
                "message": f"Authentication failed: {response.status_code}",
                "sync_status": "error"
            }
    except Exception as e:
        return {
            "success": False,
            "message": f"Connection error: {str(e)}",
            "sync_status": "error"
        }


def sync_defect_with_external(
    db: Session,
    defect_id: int,
    sync_data: schemas.DefectSyncRequest,
    user_id: int
):
    """Sync defect with external issue tracker"""
    defect = db.query(models.Defect).filter(models.Defect.id == defect_id).first()
    integration = db.query(models.IssueTrackerIntegration).filter(
        models.IssueTrackerIntegration.id == sync_data.integration_id
    ).first()
    
    if not defect or not integration:
        return schemas.DefectSyncResponse(
            success=False,
            message="Defect or integration not found"
        )
    
    # Validate URL to prevent SSRF attacks
    if not is_safe_url(integration.api_url):
        return schemas.DefectSyncResponse(
            success=False,
            message="Invalid or unsafe URL configuration"
        )
    
    try:
        if integration.tracker_type.lower() == "jira":
            return sync_with_jira(defect, integration, sync_data.action)
        elif integration.tracker_type.lower() == "github":
            return sync_with_github(defect, integration, sync_data.action)
        else:
            return schemas.DefectSyncResponse(
                success=False,
                message=f"Unsupported tracker type: {integration.tracker_type}"
            )
    except Exception as e:
        return schemas.DefectSyncResponse(
            success=False,
            message=f"Sync failed: {str(e)}"
        )


def sync_with_jira(
    defect: models.Defect,
    integration: models.IssueTrackerIntegration,
    action: str
):
    """Sync defect with Jira"""
    try:
        headers = {
            "Authorization": f"Bearer {integration.api_token}",
            "Content-Type": "application/json"
        }
        
        if action == "create" or not defect.external_issue_id:
            # Create new issue
            issue_data = {
                "fields": {
                    "project": {"key": integration.project_key},
                    "summary": defect.title,
                    "description": defect.description or "",
                    "issuetype": {"name": "Bug"},
                    "priority": {"name": defect.priority.value.upper()},
                    "labels": defect.tags.split(",") if defect.tags else []
                }
            }
            
            response = requests.post(
                f"{integration.api_url.rstrip('/')}/rest/api/3/issue",
                headers=headers,
                json=issue_data,
                timeout=30, allow_redirects=False
            )
            
            if response.status_code == 201:
                issue_response = response.json()
                external_issue_id = issue_response["key"]
                external_issue_url = f"{integration.api_url.rstrip('/')}/browse/{external_issue_id}"
                
                # Update defect with external info
                defect.external_issue_id = external_issue_id
                defect.external_issue_url = external_issue_url
                defect.external_sync_status = "synced"
                defect.external_last_sync = datetime.now(UTC)
                
                return schemas.DefectSyncResponse(
                    success=True,
                    message="Issue created successfully in Jira",
                    external_issue_id=external_issue_id,
                    external_issue_url=external_issue_url,
                    sync_status="synced"
                )
            else:
                return schemas.DefectSyncResponse(
                    success=False,
                    message=f"Failed to create issue: {response.text}"
                )
        else:
            # Update existing issue
            issue_data = {
                "fields": {
                    "summary": defect.title,
                    "description": defect.description or "",
                    "priority": {"name": defect.priority.value.upper()}
                }
            }
            
            response = requests.put(
                f"{integration.api_url.rstrip('/')}/rest/api/3/issue/{defect.external_issue_id}",
                headers=headers,
                json=issue_data,
                timeout=30, allow_redirects=False
            )
            
            if response.status_code == 204:
                defect.external_sync_status = "synced"
                defect.external_last_sync = datetime.now(UTC)
                
                return schemas.DefectSyncResponse(
                    success=True,
                    message="Issue updated successfully in Jira",
                    external_issue_id=defect.external_issue_id,
                    external_issue_url=defect.external_issue_url,
                    sync_status="synced"
                )
            else:
                return schemas.DefectSyncResponse(
                    success=False,
                    message=f"Failed to update issue: {response.text}"
                )
    except Exception as e:
        return schemas.DefectSyncResponse(
            success=False,
            message=f"Jira sync error: {str(e)}"
        )


def sync_with_github(
    defect: models.Defect,
    integration: models.IssueTrackerIntegration,
    action: str
):
    """Sync defect with GitHub"""
    try:
        headers = {
            "Authorization": f"token {integration.api_token}",
            "Accept": "application/vnd.github.v3+json"
        }
        
        # owner/repo lives in project_key (the form's api_url is the API host,
        # e.g. https://api.github.com).
        if "/" not in (integration.project_key or ""):
            return schemas.DefectSyncResponse(
                success=False,
                message="GitHub project_key must be in 'owner/repo' format"
            )
        repo_path = "/".join(part.strip() for part in integration.project_key.split("/", 1))
        issues_url = f"{integration.api_url.rstrip('/')}/repos/{repo_path}/issues"

        if action == "create" or not defect.external_issue_id:
            # Create new issue
            issue_data = {
                "title": defect.title,
                "body": defect.description or "",
                "labels": defect.tags.split(",") if defect.tags else []
            }
            
            response = requests.post(
                issues_url,
                headers=headers,
                json=issue_data,
                timeout=30, allow_redirects=False
            )
            
            if response.status_code == 201:
                issue_response = response.json()
                external_issue_id = str(issue_response["number"])
                external_issue_url = issue_response["html_url"]
                
                # Update defect with external info
                defect.external_issue_id = external_issue_id
                defect.external_issue_url = external_issue_url
                defect.external_sync_status = "synced"
                defect.external_last_sync = datetime.now(UTC)
                
                return schemas.DefectSyncResponse(
                    success=True,
                    message="Issue created successfully in GitHub",
                    external_issue_id=external_issue_id,
                    external_issue_url=external_issue_url,
                    sync_status="synced"
                )
            else:
                return schemas.DefectSyncResponse(
                    success=False,
                    message=f"Failed to create issue: {response.text}"
                )
        else:
            # Update existing issue
            issue_data = {
                "title": defect.title,
                "body": defect.description or ""
            }
            
            response = requests.patch(
                f"{issues_url}/{defect.external_issue_id}",
                headers=headers,
                json=issue_data,
                timeout=30, allow_redirects=False
            )
            
            if response.status_code == 200:
                defect.external_sync_status = "synced"
                defect.external_last_sync = datetime.now(UTC)
                
                return schemas.DefectSyncResponse(
                    success=True,
                    message="Issue updated successfully in GitHub",
                    external_issue_id=defect.external_issue_id,
                    external_issue_url=defect.external_issue_url,
                    sync_status="synced"
                )
            else:
                return schemas.DefectSyncResponse(
                    success=False,
                    message=f"Failed to update issue: {response.text}"
                )
    except Exception as e:
        return schemas.DefectSyncResponse(
            success=False,
            message=f"GitHub sync error: {str(e)}"
        )


# Defect Templates CRUD Functions

def get_defect_templates(db: Session, project_id: int):
    """Get all templates for a project"""
    return db.query(models.DefectTemplate).filter(
        models.DefectTemplate.project_id == project_id,
        models.DefectTemplate.is_active == True
    ).all()


def create_defect_template(
    db: Session,
    template: schemas.DefectTemplateCreate,
    project_id: int,
    created_by: int
):
    """Create a new defect template"""
    db_template = models.DefectTemplate(
        **template.model_dump(),
        project_id=project_id,
        created_by=created_by
    )
    db.add(db_template)
    db.commit()
    db.refresh(db_template)
    return db_template


def update_defect_template(
    db: Session,
    template_id: int,
    template_update: schemas.DefectTemplateUpdate
):
    """Update a defect template"""
    db_template = db.query(models.DefectTemplate).filter(
        models.DefectTemplate.id == template_id
    ).first()
    
    if db_template:
        update_data = template_update.model_dump(exclude_unset=True)
        for field, value in update_data.items():
            setattr(db_template, field, value)
        
        db_template.updated_at = datetime.now(UTC)
        db.commit()
        db.refresh(db_template)
    
    return db_template


def delete_defect_template(db: Session, template_id: int):
    """Delete a defect template"""
    db_template = db.query(models.DefectTemplate).filter(
        models.DefectTemplate.id == template_id
    ).first()
    
    if db_template:
        db.delete(db_template)
        db.commit()
        return True
    return False

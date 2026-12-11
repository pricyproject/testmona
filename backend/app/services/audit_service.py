from sqlalchemy.orm import Session, joinedload
from sqlalchemy import and_, or_, desc, func, cast, String
from typing import Optional, List, Dict, Any, Union
from datetime import datetime, timedelta, UTC
from fastapi import Depends
import json
import logging

from ..models import AuditTrail, User, EntityType
from .request_context import current_client_ip, current_user_agent
from ..schemas_audit import (
    AuditTrailCreate, AuditTrailUpdate, AuditTrailResponse, 
    AuditTrailFilter, ActivitySummary, EntityHistory, 
    ActivityCount, EntityCount, TopUser
)
from ..database import get_db

logger = logging.getLogger(__name__)


class AuditService:
    def __init__(self, db: Session):
        self.db = db

    def _is_audit_enabled(self, entity_type: Optional[Union[str, EntityType]] = None) -> bool:
        """Check if audit logging is enabled globally and for the specific entity type
        
        Critical entity types (SYSTEM_SETTING, USER) are always audited regardless of configuration
        to maintain security and compliance.
        """
        # Critical entity types that must always be audited
        CRITICAL_ENTITY_TYPES = {"system_setting", "user"}
        entity_type_value = entity_type.value if isinstance(entity_type, EntityType) else entity_type
        
        try:
            from ..crud import get_system_setting
            setting = get_system_setting(self.db, key="audit_trail_config")
            if setting is None:
                # Default: audit is enabled for all entities
                return True
            
            try:
                config_data = json.loads(setting.value) if setting.value else {}
            except (json.JSONDecodeError, TypeError):
                # If config is invalid, default to enabled
                return True
            
            # Validate config_data structure
            if not isinstance(config_data, dict):
                return True
            
            # Critical entity types are always audited
            if entity_type_value and entity_type_value in CRITICAL_ENTITY_TYPES:
                return True
            
            # Check global enabled flag first
            # If globally disabled, entity-specific settings are ignored
            global_enabled = config_data.get("enabled", True)
            if not isinstance(global_enabled, bool):
                global_enabled = True  # Default to True if invalid type
            
            if not global_enabled:
                return False
            
            # Check entity-specific setting if provided
            if entity_type_value:
                entity_settings = config_data.get("entity_settings", {})
                if not isinstance(entity_settings, dict):
                    entity_settings = {}
                # If entity type is explicitly set to False, disable it
                # If not set or set to True, enable it (default behavior)
                entity_enabled = entity_settings.get(entity_type_value, True)
                if not isinstance(entity_enabled, bool):
                    entity_enabled = True  # Default to True if invalid type
                return entity_enabled
            
            return True
        except Exception:
            # If there's any error checking config, default to enabled to avoid losing audit data
            logger.exception("Error checking audit config; defaulting to enabled")
            return True

    # Entity types whose changes surface in a project's activity feed. Used to
    # decide whether audit logging is *effectively* off for the activity page —
    # critical types (user/system_setting) are always audited but rarely
    # project-scoped, so they don't keep the project feed "alive".
    PROJECT_AUDITABLE_ENTITIES = [
        "test_case", "test_suite", "test_run", "test_result", "test_plan",
        "requirement", "defect", "milestone", "test_case_section",
        "test_execution", "shared_step", "custom_field",
    ]

    def get_audit_status(self) -> dict:
        """Return the effective audit-logging status for the activity UI.

        - enabled: the global on/off flag
        - disabled_entities: project-relevant entity types currently not logged
        - effectively_off: True when no project activity can be recorded at all
          (global flag off, or every project-relevant entity disabled)
        """
        config_data: dict = {}
        try:
            from ..crud import get_system_setting
            setting = get_system_setting(self.db, key="audit_trail_config")
            if setting and setting.value:
                parsed = json.loads(setting.value)
                if isinstance(parsed, dict):
                    config_data = parsed
        except (json.JSONDecodeError, TypeError):
            config_data = {}
        except Exception:
            logger.exception("Error reading audit config for status; assuming enabled")
            config_data = {}

        global_enabled = config_data.get("enabled", True)
        if not isinstance(global_enabled, bool):
            global_enabled = True
        entity_settings = config_data.get("entity_settings", {})
        if not isinstance(entity_settings, dict):
            entity_settings = {}

        def entity_on(entity: str) -> bool:
            value = entity_settings.get(entity, True)
            return value if isinstance(value, bool) else True

        if not global_enabled:
            disabled = list(self.PROJECT_AUDITABLE_ENTITIES)
        else:
            disabled = [e for e in self.PROJECT_AUDITABLE_ENTITIES if not entity_on(e)]

        effectively_off = (not global_enabled) or (
            len(disabled) == len(self.PROJECT_AUDITABLE_ENTITIES)
        )
        return {
            "enabled": global_enabled,
            "disabled_entities": disabled,
            "effectively_off": effectively_off,
        }

    def create_audit_trail(self, audit_data: AuditTrailCreate) -> Optional[AuditTrail]:
        """Create a new audit trail entry if audit is enabled for the entity type"""
        # Check if audit is enabled for this entity type
        if not self._is_audit_enabled(audit_data.entity_type):
            # Audit is disabled for this entity type, skip logging
            return None

        audit_payload = audit_data.model_dump()
        audit_payload["ip_address"] = audit_payload.get("ip_address") or current_client_ip()
        audit_payload["user_agent"] = audit_payload.get("user_agent") or current_user_agent()
        audit_trail = AuditTrail(**audit_payload)
        # Insert inside a SAVEPOINT so a failed audit write rolls back only
        # itself, never the caller's transaction. Auditing must not break
        # (or silently undo) the business operation it records.
        try:
            with self.db.begin_nested():
                self.db.add(audit_trail)
                self.db.flush()
        except Exception as e:
            logger.error(f"Failed to create audit trail: {e}")
            return None
        try:
            self.db.commit()
            self.db.refresh(audit_trail)
        except Exception as e:
            self.db.rollback()
            logger.error(f"Failed to create audit trail: {e}")
            return None
        return audit_trail

    def get_audit_trail_by_id(self, audit_id: int) -> Optional[AuditTrail]:
        """Get audit trail by ID"""
        return self.db.query(AuditTrail).filter(AuditTrail.id == audit_id).first()

    def _build_audit_trail_query(self, filters: AuditTrailFilter):
        query = self.db.query(AuditTrail).options(joinedload(AuditTrail.user))

        if filters.user_id is not None:
            query = query.filter(AuditTrail.user_id == filters.user_id)

        if filters.action is not None:
            query = query.filter(AuditTrail.action == filters.action)

        if filters.entity_type is not None:
            query = query.filter(AuditTrail.entity_type == filters.entity_type)

        if filters.entity_id is not None:
            query = query.filter(AuditTrail.entity_id == filters.entity_id)

        if filters.project_id is not None:
            query = query.filter(AuditTrail.project_id == filters.project_id)

        if filters.date_from is not None:
            query = query.filter(AuditTrail.created_at >= filters.date_from)

        if filters.date_to is not None:
            query = query.filter(AuditTrail.created_at <= filters.date_to)

        if filters.search and filters.search.strip():
            # Escape LIKE wildcards so % / _ in user input match literally.
            escaped = (
                filters.search.strip()
                .replace("\\", "\\\\")
                .replace("%", "\\%")
                .replace("_", "\\_")
            )
            search_pattern = f"%{escaped}%"
            query = query.filter(
                or_(
                    AuditTrail.description.ilike(search_pattern, escape="\\"),
                    cast(AuditTrail.entity_type, String).ilike(search_pattern, escape="\\"),
                    cast(AuditTrail.action, String).ilike(search_pattern, escape="\\")
                )
            )

        return query

    def get_audit_trails(self, filters: AuditTrailFilter) -> tuple[List[AuditTrail], int]:
        """Get audit trails with filtering and pagination"""
        query = self._build_audit_trail_query(filters)
        total = query.count()
        audit_trails = query.order_by(desc(AuditTrail.created_at), desc(AuditTrail.id)).offset(filters.offset).limit(filters.limit).all()

        return audit_trails, total

    def get_visible_audit_trails(
        self,
        filters: AuditTrailFilter,
        current_user_id: int,
        accessible_project_ids: List[int],
        is_superuser: bool = False,
    ) -> tuple[List[AuditTrail], int]:
        """Get audit trails visible to a user before pagination is applied."""
        query = self._build_audit_trail_query(filters)

        if not is_superuser:
            visibility_filters = [AuditTrail.user_id == current_user_id]
            if accessible_project_ids:
                visibility_filters.append(AuditTrail.project_id.in_(accessible_project_ids))
            query = query.filter(or_(*visibility_filters))

        total = query.count()
        audit_trails = query.order_by(desc(AuditTrail.created_at), desc(AuditTrail.id)).offset(filters.offset).limit(filters.limit).all()

        return audit_trails, total

    def get_entity_history(self, entity_type: str, entity_id: int) -> EntityHistory:
        """Get complete history for a specific entity"""
        audit_trails = self.db.query(AuditTrail).filter(
            and_(
                AuditTrail.entity_type == entity_type,
                AuditTrail.entity_id == entity_id
            )
        ).order_by(desc(AuditTrail.created_at), desc(AuditTrail.id)).all()

        return EntityHistory(
            entity_type=entity_type,
            entity_id=entity_id,
            total_changes=len(audit_trails),
            history=[AuditTrailResponse.model_validate(audit) for audit in audit_trails]
        )

    def get_user_activity_summary(self, user_id: int, days: int = 30) -> ActivitySummary:
        """Get activity summary for a specific user"""
        date_from = datetime.now(UTC) - timedelta(days=days)
        date_to = datetime.now(UTC)

        total_activities = self.db.query(func.count(AuditTrail.id)).filter(
            and_(
                AuditTrail.user_id == user_id,
                AuditTrail.created_at >= date_from,
                AuditTrail.created_at <= date_to
            )
        ).scalar() or 0

        # Count by action
        activity_counts = (
            self.db.query(
                AuditTrail.action,
                func.count(AuditTrail.id).label('count')
            )
            .filter(
                and_(
                    AuditTrail.user_id == user_id,
                    AuditTrail.created_at >= date_from,
                    AuditTrail.created_at <= date_to
                )
            )
            .group_by(AuditTrail.action)
            .all()
        )

        # Count by entity type
        entity_counts = (
            self.db.query(
                AuditTrail.entity_type,
                func.count(AuditTrail.id).label('count')
            )
            .filter(
                and_(
                    AuditTrail.user_id == user_id,
                    AuditTrail.created_at >= date_from,
                    AuditTrail.created_at <= date_to
                )
            )
            .group_by(AuditTrail.entity_type)
            .all()
        )

        audit_status = self.get_audit_status()

        return ActivitySummary(
            user_id=user_id,
            days=days,
            total_activities=total_activities,
            activity_counts=[ActivityCount(action=action, count=count) for action, count in activity_counts],
            entity_counts=[EntityCount(entity_type=entity_type, count=count) for entity_type, count in entity_counts],
            date_from=date_from,
            date_to=date_to,
            audit_enabled=audit_status["enabled"],
            audit_disabled_entities=audit_status["disabled_entities"],
            audit_effectively_off=audit_status["effectively_off"],
        )

    def get_project_activity_summary(self, project_id: int, days: int = 30) -> ActivitySummary:
        """Get activity summary for a specific project"""
        date_to = datetime.now(UTC)
        date_from = date_to - timedelta(days=days)
        scope = (
            AuditTrail.project_id == project_id,
            AuditTrail.created_at >= date_from,
            AuditTrail.created_at <= date_to,
        )

        # Count by action
        activity_counts = (
            self.db.query(
                AuditTrail.action,
                func.count(AuditTrail.id).label('count')
            )
            .filter(*scope)
            .group_by(AuditTrail.action)
            .all()
        )

        # Count by entity type
        entity_counts = (
            self.db.query(
                AuditTrail.entity_type,
                func.count(AuditTrail.id).label('count')
            )
            .filter(*scope)
            .group_by(AuditTrail.entity_type)
            .all()
        )

        # Get top users with user information
        top_users = (
            self.db.query(
                AuditTrail.user_id,
                User.username,
                User.full_name,
                func.count(AuditTrail.id).label('activity_count')
            )
            .join(User, AuditTrail.user_id == User.id)
            .filter(*scope)
            .group_by(AuditTrail.user_id, User.username, User.full_name)
            .order_by(desc(func.count(AuditTrail.id)), AuditTrail.user_id)
            .limit(10)
            .all()
        )

        audit_status = self.get_audit_status()

        return ActivitySummary(
            project_id=project_id,
            days=days,
            total_activities=sum(count for _, count in activity_counts),
            total_contributors=self.db.query(func.count(func.distinct(AuditTrail.user_id))).filter(*scope).scalar() or 0,
            activity_counts=[ActivityCount(action=action, count=count) for action, count in activity_counts],
            entity_counts=[EntityCount(entity_type=entity_type, count=count) for entity_type, count in entity_counts],
            date_from=date_from,
            date_to=date_to,
            top_users=[TopUser(user_id=user_id, username=username, full_name=full_name, activity_count=activity_count) for user_id, username, full_name, activity_count in top_users],
            audit_enabled=audit_status["enabled"],
            audit_disabled_entities=audit_status["disabled_entities"],
            audit_effectively_off=audit_status["effectively_off"],
        )

    def update_audit_trail(self, audit_id: int, update_data: AuditTrailUpdate) -> Optional[AuditTrail]:
        """Update audit trail (limited fields for security)"""
        audit_trail = self.get_audit_trail_by_id(audit_id)
        if not audit_trail:
            return None
        
        try:
            for field, value in update_data.model_dump(exclude_unset=True).items():
                setattr(audit_trail, field, value)
            
            self.db.commit()
            self.db.refresh(audit_trail)
        except Exception as e:
            self.db.rollback()
            logger.error(f"Failed to update audit trail {audit_id}: {e}")
            raise
        return audit_trail

    def delete_audit_trail(self, audit_id: int) -> bool:
        """Delete audit trail (admin only)"""
        audit_trail = self.get_audit_trail_by_id(audit_id)
        if not audit_trail:
            return False

        try:
            self.db.delete(audit_trail)
            self.db.commit()
        except Exception as e:
            self.db.rollback()
            logger.error(f"Failed to delete audit trail {audit_id}: {e}")
            raise
        return True

    def count_project_audit_trails(self, project_id: int) -> int:
        """Count audit trail records belonging to a project."""
        return self.db.query(AuditTrail).filter(
            AuditTrail.project_id == project_id
        ).count()

    def get_project_audit_counts(self) -> List[tuple]:
        """Return (project_id, count) pairs for every project that has audit trails."""
        return (
            self.db.query(AuditTrail.project_id, func.count(AuditTrail.id))
            .filter(AuditTrail.project_id.isnot(None))
            .group_by(AuditTrail.project_id)
            .all()
        )

    def delete_project_audit_trails(self, project_id: int) -> int:
        """Delete all audit trail records for a project. Returns count deleted."""
        try:
            deleted = self.db.query(AuditTrail).filter(
                AuditTrail.project_id == project_id
            ).delete(synchronize_session=False)
            self.db.commit()
        except Exception as e:
            self.db.rollback()
            logger.error(f"Failed to delete audit trails for project {project_id}: {e}")
            raise
        return deleted

    def log_action(
        self,
        user_id: int,
        action: str,
        entity_type: str,
        entity_id: Optional[int] = None,
        project_id: Optional[int] = None,
        old_values: Optional[Dict[str, Any]] = None,
        new_values: Optional[Dict[str, Any]] = None,
        description: Optional[str] = None,
        ip_address: Optional[str] = None,
        user_agent: Optional[str] = None,
        session_id: Optional[str] = None,
        additional_metadata: Optional[Dict[str, Any]] = None
    ) -> Optional[AuditTrail]:
        """Convenience method to log an action
        
        Returns None if audit is disabled for the entity type.
        """
        # Calculate field changes over the union of keys, so fields that
        # were added or removed are reported too.
        field_changes = None
        if old_values or new_values:
            field_changes = {}
            for key in set(old_values or {}) | set(new_values or {}):
                old_value = (old_values or {}).get(key)
                new_value = (new_values or {}).get(key)
                if old_value != new_value:
                    field_changes[key] = {'old': old_value, 'new': new_value}

        audit_data = AuditTrailCreate(
            user_id=user_id,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            project_id=project_id,
            old_values=old_values,
            new_values=new_values,
            field_changes=field_changes,
            ip_address=ip_address,
            user_agent=user_agent,
            session_id=session_id,
            description=description,
            additional_metadata=additional_metadata
        )
        
        return self.create_audit_trail(audit_data)

# Dependency to get audit service
def get_audit_service(db: Session = Depends(get_db)) -> AuditService:
    return AuditService(db)

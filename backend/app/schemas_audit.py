from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator
from typing import Optional, Dict, Any, List, Union
from datetime import datetime, timezone
import json
from enum import Enum

# Import enums from models to ensure consistency
from app.models import AuditAction, EntityType

def _validate_json_size(v, field_name: str, max_chars: int = 10000):
    if v is not None and len(json.dumps(v, default=str)) > max_chars:
        raise ValueError(f'{field_name} is too large (max {max_chars} characters)')
    return v


# Base schemas
class AuditTrailBase(BaseModel):
    action: AuditAction
    entity_type: EntityType
    entity_id: Optional[int] = None
    project_id: Optional[int] = None
    old_values: Optional[Dict[str, Any]] = None
    new_values: Optional[Dict[str, Any]] = None
    field_changes: Optional[Dict[str, Any]] = None
    ip_address: Optional[str] = Field(None, max_length=45)
    user_agent: Optional[str] = Field(None, max_length=500)
    session_id: Optional[str] = Field(None, max_length=255)
    description: Optional[str] = Field(None, max_length=2000)
    additional_metadata: Optional[Dict[str, Any]] = None

    @field_validator('old_values', 'new_values', 'field_changes', 'additional_metadata')
    @classmethod
    def validate_json_fields(cls, v, info: ValidationInfo):
        return _validate_json_size(v, info.field_name)

class AuditTrailCreate(AuditTrailBase):
    user_id: int

class AuditTrailUpdate(BaseModel):
    description: Optional[str] = Field(None, max_length=2000)
    additional_metadata: Optional[Dict[str, Any]] = None

    @field_validator('additional_metadata')
    @classmethod
    def validate_metadata(cls, v):
        if v is not None and not isinstance(v, dict):
            raise ValueError('additional_metadata must be a dictionary')
        return _validate_json_size(v, 'additional_metadata', max_chars=5000)

# Response schemas
class AuditTrailResponse(AuditTrailBase):
    id: int
    user_id: int
    username: Optional[str] = None
    user_full_name: Optional[str] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)

class AuditTrailList(BaseModel):
    items: List[AuditTrailResponse]
    total: int
    limit: int
    offset: int

# Filter schemas
class AuditTrailFilter(BaseModel):
    user_id: Optional[int] = None
    action: Optional[AuditAction] = None
    entity_type: Optional[EntityType] = None
    entity_id: Optional[int] = None
    project_id: Optional[int] = None
    date_from: Optional[Union[str, datetime]] = None
    date_to: Optional[Union[str, datetime]] = None
    search: Optional[str] = None
    limit: int = Field(default=50, ge=1, le=1000)
    offset: int = Field(default=0, ge=0)

    @field_validator('date_from', 'date_to', mode='before')
    @classmethod
    def parse_date(cls, v, info: ValidationInfo):
        if v is None:
            return None
        if isinstance(v, datetime):
            return v if v.tzinfo is not None else v.replace(tzinfo=timezone.utc)
        if isinstance(v, str):
            text = v.strip()
            # Date-only form is interpreted as a full UTC day.
            try:
                parsed_date = datetime.strptime(text, '%Y-%m-%d').replace(tzinfo=timezone.utc)
                if info.field_name == 'date_to':
                    return parsed_date.replace(hour=23, minute=59, second=59, microsecond=999999)
                return parsed_date
            except ValueError:
                pass
            # Full ISO-8601 datetime (optionally with offset / trailing Z).
            try:
                parsed = datetime.fromisoformat(text.replace('Z', '+00:00'))
            except ValueError:
                raise ValueError('Date must be in YYYY-MM-DD or ISO-8601 format')
            return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)
        return v

# Activity summary schemas
class ActivityCount(BaseModel):
    action: AuditAction
    count: int

class EntityCount(BaseModel):
    entity_type: EntityType
    count: int

class TopUser(BaseModel):
    user_id: int
    username: Optional[str] = None
    full_name: Optional[str] = None
    activity_count: int

class ActivitySummary(BaseModel):
    user_id: Optional[int] = None
    project_id: Optional[int] = None
    days: int
    total_activities: int
    total_contributors: Optional[int] = None
    activity_counts: List[ActivityCount]
    entity_counts: List[EntityCount]
    date_from: datetime
    date_to: datetime
    top_users: Optional[List[TopUser]] = None
    # Audit-logging status, so the UI can distinguish "nothing happened" from
    # "logging is switched off" instead of rendering misleading zeros.
    audit_enabled: bool = True
    audit_disabled_entities: List[str] = Field(default_factory=list)
    audit_effectively_off: bool = False
    # Entity types always audited regardless of config (security/compliance),
    # so the UI can explain why their toggles have no effect.
    audit_always_on_entities: List[str] = Field(
        default_factory=lambda: ["system_setting", "user"]
    )

# Entity history schema
class EntityHistory(BaseModel):
    entity_type: EntityType
    entity_id: int
    total_changes: int
    history: List[AuditTrailResponse]

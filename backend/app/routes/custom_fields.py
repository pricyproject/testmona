"""
Custom fields routes for managing custom field definitions.
"""

from fastapi import Depends, HTTPException, Query
from sqlalchemy.orm import Session
from typing import List, Optional

from .. import crud, models, schemas, auth, rbac
from ..feature_guard import require_project_feature
from ..features import is_feature_enabled
from ..database import get_db
from ..auth import get_current_active_user


_ENTITY_TYPES = ("test_case", "test_run", "defect", "requirement")


def _raise_value_error(exc: ValueError):
    """Map CRUD ValueErrors to HTTP: uniqueness conflicts are 409, the rest 400."""
    message = str(exc)
    status_code = 409 if "already exists" in message or "already has a value" in message else 400
    raise HTTPException(status_code=status_code, detail=message)


def _ensure_feature_enabled(db: Session, project_id: Optional[int]) -> None:
    """403 when the project's plan excludes custom fields.

    ``require_project_feature`` cannot resolve a project from routes keyed by
    field/value id, so those handlers check explicitly once they know the
    owning project.
    """
    if project_id is None:
        return
    project = db.query(models.Project).filter(models.Project.id == project_id).first()
    if project is not None and not is_feature_enabled(project, "custom_fields"):
        raise HTTPException(
            status_code=403,
            detail="The 'custom_fields' feature is disabled for this project",
        )


def _resolve_entity_project(db: Session, entity_type: str, entity_id: int) -> Optional[int]:
    """Return the ``project_id`` that owns ``(entity_type, entity_id)``.

    Used by the unified endpoints to short-circuit on missing/foreign-project
    entities before doing any read or write work.
    """
    if entity_type == "test_case":
        case = crud.get_test_case(db, test_case_id=entity_id)
        if case is None or getattr(case, "is_deleted", False):
            return None
        suite = crud.get_test_suite(db, test_suite_id=case.test_suite_id)
        return suite.project_id if suite else None
    if entity_type == "test_run":
        run = db.query(models.TestRun).filter(models.TestRun.id == entity_id).first()
        return run.project_id if run else None
    if entity_type == "defect":
        defect = db.query(models.Defect).filter(models.Defect.id == entity_id).first()
        return defect.project_id if defect else None
    if entity_type == "requirement":
        req = db.query(models.Requirement).filter(models.Requirement.id == entity_id).first()
        return req.project_id if req else None
    return None


def _resolve_value_project(db: Session, value) -> Optional[int]:
    """Project that owns a custom field value row.

    The legacy ``/custom-field-values`` endpoints are reachable for all four
    entity types, so ownership is resolved from the value itself rather than
    assuming a test case.
    """
    if value is None or not value.entity_type:
        return None
    return _resolve_entity_project(db, value.entity_type, value.entity_id)


def _ensure_value_payload_matches(payload: schemas.CustomFieldValueCreate, entity_type: str, entity_id: int) -> None:
    """Sanity-check that the request body's polymorphic FK matches the URL."""
    expected_attr = f"{entity_type}_id"
    if getattr(payload, expected_attr, None) != entity_id:
        raise HTTPException(
            status_code=400,
            detail=f"Body's {expected_attr} must equal the URL's {entity_type}_id",
        )


def register_custom_fields_routes(app):
    """Register custom fields routes with the FastAPI app."""
    
    @app.get("/custom-fields/definitions",
             dependencies=[Depends(require_project_feature("custom_fields"))])
    def get_custom_fields_definitions(
        project_id: int,
        skip: int = Query(0, ge=0),
        limit: int = Query(100, ge=1, le=1000),
        entity_type: Optional[str] = Query(None, description="Filter to definitions that apply to this entity type"),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        """List custom field definitions for a project.

        ``entity_type`` (optional, one of test_case/test_run/defect/
        requirement) filters to definitions targeting that entity. A
        definition with NULL/empty ``entity_types`` is treated as
        test-case-only to preserve pre-unification behavior.
        """
        if not rbac.has_permission(current_user, "read", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)
        if entity_type is not None and entity_type not in _ENTITY_TYPES:
            raise HTTPException(status_code=400, detail=f"Unsupported entity_type: {entity_type}")

        if entity_type is not None:
            # Filtered in Python (NULL entity_types means legacy test-case-only),
            # so page through ALL definitions first, then filter, then slice.
            # (The CRUD default limit of 100 previously made definitions past
            # the first 100 invisible to filtered queries.)
            rows = []
            chunk_skip = 0
            while True:
                chunk = crud.get_custom_field_definitions(
                    db, project_id=project_id, skip=chunk_skip, limit=500
                )
                if not chunk:
                    break
                rows.extend(
                    row for row in chunk if crud.field_definition_applies_to(row, entity_type)
                )
                if len(chunk) < 500:
                    break
                chunk_skip += len(chunk)
            return rows[skip : skip + limit]
        return crud.get_custom_field_definitions(db, project_id=project_id, skip=skip, limit=limit)

    @app.post("/custom-fields/definitions", response_model=schemas.CustomFieldDefinition,
              dependencies=[Depends(require_project_feature("custom_fields"))])
    def create_custom_fields_definition(
        field: schemas.CustomFieldDefinitionCreate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        """Create custom field definition - endpoint to match frontend expectations"""
        if not rbac.has_permission(current_user, "write", field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, field.project_id)

        try:
            return crud.create_custom_field_definition(db=db, field=field, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)

    @app.get("/custom-fields/definitions/{field_id}", response_model=schemas.CustomFieldDefinition)
    def get_custom_fields_definition(
        field_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        """Get custom field definition by ID - endpoint to match frontend expectations"""
        field = crud.get_custom_field_definition(db, field_id=field_id)
        if field is None:
            raise HTTPException(status_code=404, detail="Custom field definition not found")
        
        if not rbac.has_permission(current_user, "read", field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, field.project_id)

        return field

    @app.put("/custom-fields/definitions/{field_id}", response_model=schemas.CustomFieldDefinition)
    def update_custom_fields_definition(
        field_id: int,
        field: schemas.CustomFieldDefinitionUpdate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        """Update custom field definition - endpoint to match frontend expectations"""
        # Check permissions first by getting the existing field
        existing_field = crud.get_custom_field_definition(db, field_id=field_id)
        if existing_field is None:
            raise HTTPException(status_code=404, detail="Custom field definition not found")
        
        if not rbac.has_permission(current_user, "write", existing_field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, existing_field.project_id)

        # Reuse existing CRUD function
        try:
            return crud.update_custom_field_definition(db, field_id=field_id, field=field, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)

    @app.delete("/custom-fields/definitions/{field_id}", response_model=schemas.MessageResponse)
    def delete_custom_fields_definition(
        field_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        """Delete custom field definition - endpoint to match frontend expectations"""
        # Check permissions first by getting the existing field
        existing_field = crud.get_custom_field_definition(db, field_id=field_id)
        if existing_field is None:
            raise HTTPException(status_code=404, detail="Custom field definition not found")
        
        if not rbac.has_permission(current_user, "manage_projects", existing_field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, existing_field.project_id)

        # Reuse existing CRUD function
        crud.delete_custom_field_definition(db, field_id=field_id, user_id=current_user.id)
        return {"message": "Custom field definition deleted successfully"}

    @app.get("/test-cases/{test_case_id}/with-custom-fields", response_model=schemas.TestCaseWithCustomFields)
    def get_test_case_with_custom_fields(
        test_case_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        """Get test case with custom fields"""
        test_case = crud.get_test_case(db, test_case_id=test_case_id)
        if test_case is None or getattr(test_case, "is_deleted", False):
            raise HTTPException(status_code=404, detail="Test case not found")

        test_suite = crud.get_test_suite(db, test_suite_id=test_case.test_suite_id)
        if test_suite is None:
            raise HTTPException(status_code=404, detail="Test case not found")
        if not rbac.has_permission(current_user, "read", test_suite.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, test_suite.project_id)

        return crud.get_test_case_with_custom_fields(db, test_case_id=test_case_id)

    # ----------------------------------------------------------------------
    # Unified polymorphic endpoints — same engine for cases/runs/defects/reqs
    # ----------------------------------------------------------------------

    @app.get(
        "/custom-fields/entities/{entity_type}/{entity_id}/values",
        response_model=List[schemas.CustomFieldValue],
    )
    def list_entity_custom_field_values(
        entity_type: str,
        entity_id: int,
        skip: int = Query(0, ge=0),
        limit: int = Query(1000, ge=1, le=1000),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """List custom field values attached to one entity (case/run/defect/requirement)."""
        if entity_type not in _ENTITY_TYPES:
            raise HTTPException(status_code=400, detail=f"Unsupported entity_type: {entity_type}")
        project_id = _resolve_entity_project(db, entity_type, entity_id)
        if project_id is None:
            raise HTTPException(status_code=404, detail=f"{entity_type} not found")
        if not rbac.has_permission(current_user, "read", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)
        values = crud.get_custom_field_values(db, entity_type=entity_type, entity_id=entity_id)
        return values[skip : skip + limit]

    @app.post(
        "/custom-fields/entities/{entity_type}/{entity_id}/values",
        response_model=schemas.CustomFieldValue,
        status_code=201,
    )
    def create_entity_custom_field_value(
        entity_type: str,
        entity_id: int,
        payload: schemas.CustomFieldValueCreate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        if entity_type not in _ENTITY_TYPES:
            raise HTTPException(status_code=400, detail=f"Unsupported entity_type: {entity_type}")
        _ensure_value_payload_matches(payload, entity_type, entity_id)

        project_id = _resolve_entity_project(db, entity_type, entity_id)
        if project_id is None:
            raise HTTPException(status_code=404, detail=f"{entity_type} not found")
        if not rbac.has_permission(current_user, "write", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        try:
            return crud.create_custom_field_value(db=db, value=payload, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)

    @app.put(
        "/custom-fields/entities/{entity_type}/{entity_id}/values/{value_id}",
        response_model=schemas.CustomFieldValue,
    )
    def update_entity_custom_field_value(
        entity_type: str,
        entity_id: int,
        value_id: int,
        payload: schemas.CustomFieldValueUpdate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        if entity_type not in _ENTITY_TYPES:
            raise HTTPException(status_code=400, detail=f"Unsupported entity_type: {entity_type}")
        db_value = crud.get_custom_field_value(db, value_id=value_id)
        if db_value is None:
            raise HTTPException(status_code=404, detail="Custom field value not found")
        # Verify the URL identifies the owner of this value — block cross-entity edits.
        if getattr(db_value, f"{entity_type}_id", None) != entity_id:
            raise HTTPException(status_code=404, detail="Custom field value does not belong to this entity")

        project_id = _resolve_entity_project(db, entity_type, entity_id)
        if project_id is None:
            raise HTTPException(status_code=404, detail=f"{entity_type} not found")
        if not rbac.has_permission(current_user, "write", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        try:
            return crud.update_custom_field_value(db, value_id=value_id, value=payload, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)

    @app.delete("/custom-fields/entities/{entity_type}/{entity_id}/values/{value_id}", status_code=204)
    def delete_entity_custom_field_value(
        entity_type: str,
        entity_id: int,
        value_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        if entity_type not in _ENTITY_TYPES:
            raise HTTPException(status_code=400, detail=f"Unsupported entity_type: {entity_type}")
        db_value = crud.get_custom_field_value(db, value_id=value_id)
        if db_value is None:
            raise HTTPException(status_code=404, detail="Custom field value not found")
        if getattr(db_value, f"{entity_type}_id", None) != entity_id:
            raise HTTPException(status_code=404, detail="Custom field value does not belong to this entity")

        project_id = _resolve_entity_project(db, entity_type, entity_id)
        if project_id is None:
            raise HTTPException(status_code=404, detail=f"{entity_type} not found")
        if not rbac.has_permission(current_user, "delete", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        try:
            crud.delete_custom_field_value(db, value_id=value_id, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)
        return

    # Custom Field Definition Endpoints (original path)
    @app.post("/custom-field-definitions/", response_model=schemas.CustomFieldDefinition)
    def create_custom_field_definition_original(
        field: schemas.CustomFieldDefinitionCreate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        if not rbac.has_permission(current_user, "write", field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, field.project_id)

        try:
            return crud.create_custom_field_definition(db=db, field=field, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)

    @app.get("/custom-field-definitions")
    def read_custom_field_definitions_original(
        project_id: int = None,
        skip: int = Query(0, ge=0),
        limit: int = Query(100, ge=1, le=1000),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        if not project_id:
            raise HTTPException(status_code=400, detail="project_id is required")
        if not rbac.has_permission(current_user, "read", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        return crud.get_custom_field_definitions(db, project_id=project_id, skip=skip, limit=limit)

    @app.get("/custom-field-definitions/{field_id}", response_model=schemas.CustomFieldDefinition)
    def read_custom_field_definition_original(
        field_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        field = crud.get_custom_field_definition(db, field_id=field_id)
        if field is None:
            raise HTTPException(status_code=404, detail="Custom field definition not found")
        
        if not rbac.has_permission(current_user, "read", field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, field.project_id)

        return field

    @app.put("/custom-field-definitions/{field_id}", response_model=schemas.CustomFieldDefinition)
    def update_custom_field_definition_original(
        field_id: int,
        field: schemas.CustomFieldDefinitionUpdate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        db_field = crud.get_custom_field_definition(db, field_id=field_id)
        if db_field is None:
            raise HTTPException(status_code=404, detail="Custom field definition not found")
        
        if not rbac.has_permission(current_user, "write", db_field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, db_field.project_id)

        try:
            return crud.update_custom_field_definition(db, field_id=field_id, field=field, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)

    @app.delete("/custom-field-definitions/{field_id}", response_model=schemas.MessageResponse)
    def delete_custom_field_definition_original(
        field_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        db_field = crud.get_custom_field_definition(db, field_id=field_id)
        if db_field is None:
            raise HTTPException(status_code=404, detail="Custom field definition not found")
        
        if not rbac.has_permission(current_user, "manage_projects", db_field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, db_field.project_id)
        
        crud.delete_custom_field_definition(db, field_id=field_id, user_id=current_user.id)
        return {"message": "Custom field definition deleted successfully"}

    @app.get("/custom-field-definitions/{field_id}/with-values", response_model=schemas.CustomFieldDefinitionWithValues)
    def read_custom_field_definition_with_values(
        field_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        field = crud.get_custom_field_definition(db, field_id=field_id)
        if field is None:
            raise HTTPException(status_code=404, detail="Custom field definition not found")
        
        if not rbac.has_permission(current_user, "read", field.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, field.project_id)
        
        # Get values for this field
        values = crud.get_custom_field_values(db, field_definition_id=field_id)
        
        # Return field with values (manual construction since we don't have a direct relationship)
        field_dict = field.__dict__.copy()
        field_dict['values'] = values
        return schemas.CustomFieldDefinitionWithValues(**field_dict)

    # Custom Field Value Endpoints
    @app.post("/custom-field-values/", response_model=schemas.CustomFieldValue)
    def create_custom_field_value(
        value: schemas.CustomFieldValueCreate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        entity_type = next(
            (t for t in _ENTITY_TYPES if getattr(value, f"{t}_id", None) is not None), None
        )
        owner_id = getattr(value, f"{entity_type}_id", None) if entity_type else None
        if entity_type is None or owner_id is None:
            raise HTTPException(status_code=400, detail="A test_case_id, test_run_id, defect_id or requirement_id is required")

        project_id = _resolve_entity_project(db, entity_type, owner_id)
        if project_id is None:
            raise HTTPException(status_code=404, detail=f"{entity_type} not found")
        if not rbac.has_permission(current_user, "write", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        try:
            return crud.create_custom_field_value(db=db, value=value, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)

    @app.get("/custom-field-values/", response_model=List[schemas.CustomFieldValue])
    def read_custom_field_values(
        test_case_id: int = None,
        field_definition_id: int = None,
        skip: int = Query(0, ge=0),
        limit: int = Query(1000, ge=1, le=1000),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        project_id = None
        if test_case_id is not None:
            project_id = _resolve_entity_project(db, "test_case", test_case_id)
            if project_id is None:
                raise HTTPException(status_code=404, detail="Test case not found")
        elif field_definition_id is not None:
            field_def = crud.get_custom_field_definition(db, field_id=field_definition_id)
            if field_def is None:
                raise HTTPException(status_code=404, detail="Custom field definition not found")
            project_id = field_def.project_id
        else:
            raise HTTPException(status_code=400, detail="At least one of test_case_id or field_definition_id is required")

        if project_id is not None and not rbac.has_permission(current_user, "read", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        values = crud.get_custom_field_values(db, test_case_id=test_case_id, field_definition_id=field_definition_id)
        if test_case_id is None and field_definition_id is not None:
            # Values of soft-deleted test cases are invisible elsewhere;
            # don't leak them through the by-definition listing either.
            case_ids = {v.test_case_id for v in values if v.test_case_id is not None}
            if case_ids:
                deleted_ids = {
                    row[0] for row in db.query(models.TestCase.id).filter(
                        models.TestCase.id.in_(case_ids),
                        models.TestCase.is_deleted.is_(True),
                    ).all()
                }
                if deleted_ids:
                    values = [v for v in values if v.test_case_id not in deleted_ids]
        return values[skip : skip + limit]

    @app.get("/custom-field-values/{value_id}", response_model=schemas.CustomFieldValue)
    def read_custom_field_value(
        value_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        value = crud.get_custom_field_value(db, value_id=value_id)
        if value is None:
            raise HTTPException(status_code=404, detail="Custom field value not found")

        project_id = _resolve_value_project(db, value)
        if project_id is None:
            raise HTTPException(
                status_code=404,
                detail="The entity that owns this custom field value no longer exists",
            )
        if not rbac.has_permission(current_user, "read", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        return value

    @app.put("/custom-field-values/{value_id}", response_model=schemas.CustomFieldValue)
    def update_custom_field_value(
        value_id: int,
        value: schemas.CustomFieldValueUpdate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        db_value = crud.get_custom_field_value(db, value_id=value_id)
        if db_value is None:
            raise HTTPException(status_code=404, detail="Custom field value not found")

        project_id = _resolve_value_project(db, db_value)
        if project_id is None:
            raise HTTPException(
                status_code=404,
                detail="The entity that owns this custom field value no longer exists",
            )
        if not rbac.has_permission(current_user, "write", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        try:
            return crud.update_custom_field_value(db, value_id=value_id, value=value, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)

    @app.delete("/custom-field-values/{value_id}", response_model=schemas.MessageResponse)
    def delete_custom_field_value(
        value_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        db_value = crud.get_custom_field_value(db, value_id=value_id)
        if db_value is None:
            raise HTTPException(status_code=404, detail="Custom field value not found")

        project_id = _resolve_value_project(db, db_value)
        if project_id is None:
            raise HTTPException(
                status_code=404,
                detail="The entity that owns this custom field value no longer exists",
            )
        if not rbac.has_permission(current_user, "delete", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _ensure_feature_enabled(db, project_id)

        try:
            crud.delete_custom_field_value(db, value_id=value_id, user_id=current_user.id)
        except ValueError as exc:
            _raise_value_error(exc)
        return {"message": "Custom field value deleted successfully"}

"""Advanced Search — run TQL queries across entities (defects, requirements,
test cases) within a project and get back a uniform results envelope.

This is the cross-entity home for TQL. The defects list endpoint also accepts a
raw ``?tql=`` for API callers, but the full UI (catalog, pagination, export,
share) lives here. See :mod:`app.services.tql` for the language, registries, and
entity dispatch.
"""

from __future__ import annotations

import csv
import io
import logging
from typing import Optional

from fastapi import Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import models, rbac, schemas
from ..feature_guard import require_project_feature
from ..features import is_feature_enabled
from ..auth import get_current_active_user
from ..crud import safe_commit
from ..database import get_db
from ..services.ai_manager import AICompletionRequest, generate_ai_completion
from ..services.ai_prompt_service import (
    build_tql_builder_prompt,
    clean_ai_text,
    extract_json_object,
)
from ..services.tql import (
    EvalContext,
    TQLError,
    ast_to_json,
    compile_tql,
    entity_catalog,
    execute_search,
    export_search,
    field_catalog,
    get_entity,
    parse,
    value_suggestions,
)

SAVED_SEARCH_SCOPE = "advanced_search"

# Advanced-search entity keys -> the project feature toggle that gates them.
# When that feature is disabled for a project the entity is hidden from the
# picker and any query/value/export request for it is rejected, so disabled
# modules stay fully inaccessible through search.
ENTITY_FEATURE = {
    "defects": "defects",
    "requirements": "requirements",
    "test_cases": "test_cases",
    "test_plans": "test_plans",
    "test_executions": "test_runs",
    "docs": "doc_hub",
}


def _entity_disabled(project, entity: str) -> bool:
    feature = ENTITY_FEATURE.get(entity)
    return feature is not None and not is_feature_enabled(project, feature)

# Leading characters a spreadsheet may interpret as a formula. Neutralized on
# CSV export so a stored value like ``=cmd|...`` can't execute on open.
_CSV_FORMULA_TRIGGERS = ("=", "+", "-", "@", "\t", "\r")


def _csv_safe(value):
    """Defang CSV formula injection by prefixing risky leading characters.

    Leading spaces/tabs are skipped for the check: several spreadsheet
    parsers trim them before deciding a cell is a formula."""
    if isinstance(value, str) and value:
        stripped = value.lstrip(" \t")
        if stripped and stripped[0] in _CSV_FORMULA_TRIGGERS:
            return "'" + value
    return value


class SavedSearchCreate(BaseModel):
    project_id: int
    name: str = Field(min_length=1, max_length=120)
    entity: str
    tql: str = Field(default="", max_length=2000)
    is_shared: bool = False

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            raise ValueError("Name must not be blank")
        return cleaned


class TqlBuildRequest(BaseModel):
    project_id: int
    # Optional: when omitted (the default), the AI auto-detects the best-matching
    # entity from those enabled for the project. When provided, the build is pinned
    # to that one entity.
    entity: Optional[str] = None
    question: str = Field(min_length=1, max_length=1000)

    @field_validator("question")
    @classmethod
    def validate_question(cls, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            raise ValueError("Question must not be empty")
        return cleaned


def _saved_search_view(row: models.SavedFilter) -> dict:
    definition = row.definition or {}
    return {
        "id": row.id,
        "name": row.name,
        "entity": definition.get("entity"),
        "tql": definition.get("tql", ""),
        "is_shared": row.is_shared,
        "is_owner": True,
    }

logger = logging.getLogger(__name__)


def register_advanced_search_routes(app) -> None:

    def _require_project_access(current_user, project_id: int, db: Session):
        if not rbac.has_permission(current_user, "read", project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        project = db.query(models.Project).filter(models.Project.id == project_id).first()
        if project is None:
            raise HTTPException(status_code=404, detail="Project not found")
        return project

    def _require_entity_enabled(project, entity: str) -> None:
        if _entity_disabled(project, entity):
            raise HTTPException(
                status_code=403,
                detail=f"The '{entity}' entity is disabled for this project",
            )

    @app.get("/advanced-search/entities", tags=["Advanced Search"],
             dependencies=[Depends(require_project_feature("advanced_search"))])
    def get_advanced_search_entities(
        project_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """List searchable entities (excluding modules disabled for this project)."""
        project = _require_project_access(current_user, project_id, db)
        entities = [e for e in entity_catalog() if not _entity_disabled(project, e["key"])]
        return {"entities": entities}

    @app.get("/advanced-search/values", tags=["Advanced Search"],
             dependencies=[Depends(require_project_feature("advanced_search"))])
    def get_advanced_search_values(
        project_id: int,
        entity: str = Query(...),
        field: str = Query(..., description="Field name to suggest values for"),
        q: str = Query("", max_length=200, description="Partial value being typed"),
        limit: int = Query(15, ge=1, le=50),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """Distinct existing values of a field (for value autocomplete)."""
        project = _require_project_access(current_user, project_id, db)
        _require_entity_enabled(project, entity)
        try:
            return {"values": value_suggestions(db, entity, field, project_id, q, limit)}
        except TQLError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/advanced-search", tags=["Advanced Search"],
             dependencies=[Depends(require_project_feature("advanced_search"))])
    def run_advanced_search(
        project_id: int,
        entity: str = Query(..., description="Entity to search: defects | requirements | test_cases"),
        tql: Optional[str] = Query(
            None,
            max_length=2000,
            description="TQL expression, e.g. status = OPEN AND priority IN (HIGH, URGENT)",
        ),
        limit: int = Query(50, ge=1, le=200),
        offset: int = Query(0, ge=0),
        tz_offset: int = Query(
            0, ge=-840, le=840,
            description="Client timezone offset in minutes (JS getTimezoneOffset), so bare date literals match the locally-displayed dates.",
        ),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """Run a paginated TQL query for one entity within one project."""
        project = _require_project_access(current_user, project_id, db)
        _require_entity_enabled(project, entity)
        try:
            return execute_search(
                db=db,
                entity_key=entity,
                project_id=project_id,
                tql=tql,
                context=EvalContext(current_user_id=current_user.id, tz_offset_minutes=tz_offset),
                limit=limit,
                offset=offset,
            )
        except TQLError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    def _resolve_built_entity(ai_value, candidate_keys: list, candidates: list, forced):
        """Resolve which entity the build is for.

        A pinned ``forced`` entity always wins. Otherwise the AI's chosen value is
        matched (case-insensitively) against candidate keys, then their labels;
        anything unrecognized falls back to the first candidate so we always have a
        real, enabled entity to compile against."""
        if forced:
            return forced
        value = str(ai_value or "").strip().lower()
        if value:
            by_key = {c["key"].lower(): c["key"] for c in candidates}
            if value in by_key:
                return by_key[value]
            by_label = {str(c.get("label") or "").lower(): c["key"] for c in candidates}
            if value in by_label:
                return by_label[value]
        return candidate_keys[0]

    @app.post("/advanced-search/ai-build", tags=["Advanced Search"],
              dependencies=[Depends(require_project_feature("advanced_search"))])
    async def build_advanced_search_query(
        payload: TqlBuildRequest,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """Turn a plain-language question into a TQL query.

        By default the AI also picks the best-matching entity from those enabled for
        the project (pass ``entity`` to pin one instead). The generated TQL is then
        compiled against the chosen entity's field registry so the response reports
        whether it is runnable. Spending the project's AI budget requires write
        access (a read-only viewer cannot trigger paid calls).
        """
        project = _require_project_access(current_user, payload.project_id, db)
        if not rbac.has_permission(current_user, "write", payload.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")

        # Candidate entities = those enabled for this project (so the AI can never
        # pick, nor a query reach, a disabled module).
        catalog = [e for e in entity_catalog() if not _entity_disabled(project, e["key"])]
        if payload.entity:
            # Pinned entity: must be enabled + a real entity key.
            _require_entity_enabled(project, payload.entity)
            try:
                spec = get_entity(payload.entity)
            except TQLError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
            candidates = [{"key": spec.key, "label": spec.label, "fields": field_catalog(spec.registry)}]
        else:
            candidates = catalog
            if not candidates:
                raise HTTPException(
                    status_code=400,
                    detail="No searchable entities are enabled for this project",
                )

        candidate_keys = [c["key"] for c in candidates]
        prompt = build_tql_builder_prompt(candidates, payload.question)
        result = await generate_ai_completion(
            db,
            AICompletionRequest(prompt=prompt, max_tokens=500, temperature=0, timeout_seconds=60),
            operation="advanced_search_tql_build",
            project_id=payload.project_id,
            user_id=current_user.id,
            entity_type="project",
            entity_id=payload.project_id,
        )

        try:
            parsed = extract_json_object(result.content)
        except Exception as exc:
            logger.warning("Failed to parse AI TQL builder response: %s", exc)
            raise HTTPException(status_code=502, detail="AI response could not be parsed into a query") from exc

        entity_key = _resolve_built_entity(
            parsed.get("entity"), candidate_keys, candidates, payload.entity,
        )
        tql = clean_ai_text(parsed.get("tql"), 2000)
        explanation = clean_ai_text(parsed.get("explanation"), 500)
        # The resolved entity is always one of our enabled candidates, so get_entity
        # cannot fail here — but guard anyway so a registry surprise can't 500.
        try:
            spec = get_entity(entity_key)
        except TQLError as exc:
            raise HTTPException(status_code=502, detail="AI selected an unavailable entity") from exc

        # Validate the generated query against the chosen entity so the UI can warn
        # before running it (an invalid query is still returned so the user can fix
        # it). An empty TQL is a valid "match everything" query for the entity.
        valid = True
        validation_error = None
        if tql.strip():
            try:
                compile_tql(tql, spec.registry, EvalContext(current_user_id=current_user.id))
            except TQLError as exc:
                valid = False
                validation_error = str(exc)

        return {
            "entity": spec.key,
            "tql": tql,
            "explanation": explanation,
            "valid": valid,
            "validation_error": validation_error,
            "provider": result.provider,
            "model": result.model,
        }

    @app.get("/advanced-search/export", tags=["Advanced Search"],
             dependencies=[Depends(require_project_feature("advanced_search"))])
    def export_advanced_search(
        project_id: int,
        entity: str = Query(...),
        tql: Optional[str] = Query(None, max_length=2000),
        tz_offset: int = Query(0, ge=-840, le=840),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """Export all matching rows (capped) for the query as a CSV download."""
        project = _require_project_access(current_user, project_id, db)
        _require_entity_enabled(project, entity)
        try:
            entity_key, rows = export_search(
                db=db,
                entity_key=entity,
                project_id=project_id,
                tql=tql,
                context=EvalContext(current_user_id=current_user.id, tz_offset_minutes=tz_offset),
            )
        except TQLError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        buffer = io.StringIO()
        # Always emit a header row — an empty result is a header-only CSV,
        # not a 0-byte file. Field names come from the entity spec when
        # there are no rows to infer them from.
        fieldnames = list(rows[0].keys()) if rows else list(get_entity(entity_key).result_fields)
        if fieldnames:
            writer = csv.DictWriter(buffer, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows({k: _csv_safe(v) for k, v in row.items()} for row in rows)
        return Response(
            content=buffer.getvalue(),
            media_type="text/csv",
            headers={
                "Content-Disposition": f'attachment; filename="{entity_key}-search.csv"',
            },
        )

    # --- saved searches (persisted as SavedFilter, scope=advanced_search) -----

    @app.get("/advanced-search/saved", tags=["Advanced Search"],
             dependencies=[Depends(require_project_feature("advanced_search"))])
    def list_saved_searches(
        project_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """List the user's saved searches (plus shared ones) for a project."""
        _require_project_access(current_user, project_id, db)
        rows = (
            db.query(models.SavedFilter)
            .filter(
                models.SavedFilter.project_id == project_id,
                models.SavedFilter.scope == SAVED_SEARCH_SCOPE,
                (models.SavedFilter.user_id == current_user.id)
                | (models.SavedFilter.is_shared.is_(True)),
            )
            .order_by(models.SavedFilter.name.asc())
            .all()
        )
        out = []
        for row in rows:
            view = _saved_search_view(row)
            view["is_owner"] = row.user_id == current_user.id
            out.append(view)
        return {"saved": out}

    @app.post("/advanced-search/saved", status_code=201, tags=["Advanced Search"],
              dependencies=[Depends(require_project_feature("advanced_search"))])
    def create_saved_search(
        payload: SavedSearchCreate,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """Validate a query and persist it (text + structured AST) for reuse."""
        project = _require_project_access(current_user, payload.project_id, db)
        # Persisting (especially shared) searches is a write: viewers with
        # read access can run searches but not publish saved ones.
        if not rbac.has_permission(current_user, "write", payload.project_id, db):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        _require_entity_enabled(project, payload.entity)
        try:
            spec = get_entity(payload.entity)
            # Validate the query against the entity, and capture the AST.
            compile_tql(payload.tql, spec.registry, EvalContext(current_user_id=current_user.id))
            ast = ast_to_json(parse(payload.tql))
        except TQLError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        name = payload.name.strip()

        def _find_existing():
            # Names are unique per owner/project/scope, matched
            # case-insensitively so "Mine" and "mine" upsert the same row.
            candidates = (
                db.query(models.SavedFilter)
                .filter(
                    models.SavedFilter.user_id == current_user.id,
                    models.SavedFilter.project_id == payload.project_id,
                    models.SavedFilter.scope == SAVED_SEARCH_SCOPE,
                )
                .all()
            )
            return next((c for c in candidates if c.name.lower() == name.lower()), None)

        definition = {"entity": payload.entity, "tql": payload.tql, "ast": ast}
        existing = _find_existing()
        if existing is not None:
            existing.name = name
            existing.definition = definition
            existing.is_shared = payload.is_shared
            row = existing
        else:
            row = models.SavedFilter(
                user_id=current_user.id,
                project_id=payload.project_id,
                scope=SAVED_SEARCH_SCOPE,
                name=name,
                definition=definition,
                is_shared=payload.is_shared,
            )
            db.add(row)
        try:
            safe_commit(db)
        except IntegrityError:
            # Lost a concurrent-insert race on the unique name constraint:
            # roll back and upsert the winner's row instead of 500ing.
            db.rollback()
            raced = _find_existing()
            if raced is None:
                raise HTTPException(status_code=409, detail="A saved search with this name already exists")
            raced.name = name
            raced.definition = definition
            raced.is_shared = payload.is_shared
            row = raced
            safe_commit(db)
        db.refresh(row)
        view = _saved_search_view(row)
        view["is_owner"] = True
        return view

    @app.delete("/advanced-search/saved/{saved_id}", status_code=204, tags=["Advanced Search"],
                dependencies=[Depends(require_project_feature("advanced_search"))])
    def delete_saved_search(
        saved_id: int,
        project_id: Optional[int] = Query(None),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """Delete one of the user's own saved searches."""
        if project_id is not None:
            _require_project_access(current_user, project_id, db)
        row = (
            db.query(models.SavedFilter)
            .filter(
                models.SavedFilter.id == saved_id,
                models.SavedFilter.scope == SAVED_SEARCH_SCOPE,
            )
            .first()
        )
        if row is None or (project_id is not None and row.project_id != project_id):
            raise HTTPException(status_code=404, detail="Saved search not found")
        if row.user_id != current_user.id:
            raise HTTPException(status_code=403, detail="You can only delete your own saved searches")
        db.delete(row)
        safe_commit(db)
        return Response(status_code=204)

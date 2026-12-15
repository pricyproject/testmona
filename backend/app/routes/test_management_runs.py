from fastapi import Depends, File, Form, HTTPException, Path, Query, UploadFile
from sqlalchemy.orm import Session, joinedload, selectinload
from typing import List, Optional
from datetime import datetime, timedelta, timezone
from functools import partial
import logging
import re

from .. import crud, schemas, auth, rbac, models
from ..feature_guard import require_project_feature
from ..database import get_db
from ..auth import get_current_active_user, get_current_user
from ..models import TestCase, TestResult, TestRun, User, TestCaseRevision, ResultStatus, canonical_result_status
from ..services import notification_engine
from .test_management_helpers import *

logger = logging.getLogger(__name__)


def register_run_routes(app):
    @app.post("/test-runs", response_model=schemas.TestRun,
              dependencies=[Depends(require_project_feature("test_runs"))])
    def create_test_run(
        test_run: schemas.TestRunCreate, 
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        project = db.query(models.Project).filter(models.Project.id == test_run.project_id).first()
        if not project:
            raise HTTPException(status_code=404, detail="Project not found")
        if not rbac.has_permission(current_user, "write", test_run.project_id, db):
            raise HTTPException(status_code=403, detail="Not authorized to create test run in this project")

        _validate_test_run_scope(
            db,
            project_id=test_run.project_id,
            test_plan_id=test_run.test_plan_id,
            milestone_id=test_run.milestone_id,
            environment_id=test_run.environment_id,
            schedule_id=test_run.schedule_id,
        )
        assignee = _validate_test_run_assignee(db, test_run.assigned_to, test_run.project_id)

        # Snapshot the requested execution scope up front. Validate every case
        # before creating the run so a bad id cannot leave a half-built run.
        requested_case_ids = list(dict.fromkeys(test_run.test_case_ids or []))
        if requested_case_ids:
            valid_case_ids = {
                row[0]
                for row in db.query(TestCase.id).join(models.TestSuite).filter(
                    TestCase.id.in_(requested_case_ids),
                    models.TestSuite.project_id == test_run.project_id,
                    (TestCase.is_deleted.is_(None)) | (TestCase.is_deleted.is_(False)),
                ).all()
            }
            missing_cases = [case_id for case_id in requested_case_ids if case_id not in valid_case_ids]
            if missing_cases:
                raise HTTPException(status_code=404, detail=f"Test case(s) not found in this project: {missing_cases}")

        db_test_run = crud.create_test_run(db=db, test_run=test_run, case_ids=requested_case_ids)
        if requested_case_ids and (test_run.milestone_id or test_run.test_plan_id):
            try:
                from ..services.milestone_service import recompute_milestones_for_test_run
                recompute_milestones_for_test_run(db, db_test_run)
            except Exception as exc:
                logger.warning(f"Failed to recompute milestones for new test run: {exc}")
        _attach_test_run_progress(db, [db_test_run])
        _notify_test_run_assignee(db, db_test_run, current_user, assignee)
        
        # Create TestRunEnvironment snapshot if environment_id is provided
        if test_run.environment_id:
            try:
                environment = db.query(models.ExecutionEnvironment).filter(
                    models.ExecutionEnvironment.id == test_run.environment_id
                ).first()
                if environment:
                    # Create environment snapshot
                    test_run_env_data = {
                        "test_run_id": db_test_run.id,
                        "environment_id": test_run.environment_id,
                        "config_snapshot": {
                            "name": environment.name,
                            "description": environment.description,
                            "environment_type": environment.environment_type,
                            "config_data": environment.config_data,
                        } if environment.config_data else {
                            "name": environment.name,
                            "description": environment.description,
                            "environment_type": environment.environment_type,
                        },
                        "build_snapshot": {
                            "created_at": db_test_run.created_at.isoformat() if db_test_run.created_at else None,
                            "test_run_name": db_test_run.name,
                        }
                    }
                    crud.create_test_run_environment(db=db, test_run_environment=test_run_env_data)
            except Exception as e:
                logger.error(f"Failed to create test run environment snapshot: {e}")
        
        # Create audit trail
        try:
            from ..services.audit_service import get_audit_service
            from ..schemas_audit import AuditTrailCreate
            from ..models import AuditAction, EntityType
            audit_service = get_audit_service(db)
            audit_data = AuditTrailCreate(
                user_id=current_user.id,
                action=AuditAction.CREATE.value,
                entity_type=EntityType.TEST_RUN.value,
                entity_id=db_test_run.id,
                project_id=test_run.project_id,
                description=f"Test run created: {db_test_run.name or 'Untitled'}",
            )
            audit_service.create_audit_trail(audit_data)
        except Exception as e:
            logger.warning(f"Failed to create audit trail for test run creation: {e}")
        
        return db_test_run

    @app.get("/test-runs", response_model=List[schemas.TestRun],
             dependencies=[Depends(require_project_feature("test_runs"))])
    def read_test_runs(
        project_id: Optional[int] = Query(None, ge=1),
        skip: int = Query(0, ge=0),
        limit: int = Query(100, ge=1, le=500),
        search: Optional[str] = Query(None, min_length=1, max_length=200, description="Search test runs by name or description"),
        status: Optional[str] = Query(None, description="Filter by test run status"),
        priority: Optional[str] = Query(None, description="Filter by priority"),
        assigned_to: Optional[int] = Query(None, ge=1, description="Filter by assigned user ID"),
        test_plan_id: Optional[int] = Query(None, ge=1, description="Filter by linked test plan ID"),
        milestone_id: Optional[int] = Query(None, ge=1, description="Filter by linked milestone ID"),
        environment_id: Optional[int] = Query(None, ge=1, description="Filter by execution environment ID"),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        project_ids = None
        if project_id is not None:
            if not rbac.has_permission(current_user, "read", project_id, db):
                raise HTTPException(status_code=403, detail="Not authorized to access this project")
        else:
            # Scope in SQL before pagination so an inaccessible run on page 1
            # cannot shrink the page (B26). Permission filter only when no
            # explicit project was requested.
            project_ids = [project.id for project in rbac.get_accessible_projects(current_user, db)]
            if not project_ids:
                return []

        test_runs = crud.get_test_runs(
            db,
            project_id=project_id,
            project_ids=project_ids,
            skip=skip,
            limit=limit,
            search=search.strip() if search else None,
            status=status,
            priority=priority,
            assigned_to=assigned_to,
            test_plan_id=test_plan_id,
            milestone_id=milestone_id,
            environment_id=environment_id,
        )
        return _attach_test_run_progress(db, test_runs)

    @app.get("/test-runs/{test_run_id}", response_model=schemas.TestRun)
    def read_test_run(test_run_id: int, db: Session = Depends(get_db), current_user: schemas.User = Depends(get_current_active_user)):
        db_test_run = crud.get_test_run(db, test_run_id=test_run_id)
        if db_test_run is None:
            raise HTTPException(status_code=404, detail="Test run not found")
        
        # Check if user has permission to access this test run's project
        if not rbac.has_permission(current_user, "read", db_test_run.project_id, db):
            raise HTTPException(status_code=403, detail="Not authorized to access this test run")
        
        _attach_test_run_progress(db, [db_test_run])
        return db_test_run

    @app.get("/test-runs/{test_run_id}/environment", response_model=schemas.TestRunEnvironment)
    def get_test_run_environment(test_run_id: int, db: Session = Depends(get_db), current_user: schemas.User = Depends(get_current_active_user)):
        """Get the environment snapshot for a test run"""
        db_test_run = crud.get_test_run(db, test_run_id=test_run_id)
        if db_test_run is None:
            raise HTTPException(status_code=404, detail="Test run not found")
        
        # Check if user has permission to access this test run's project
        if not rbac.has_permission(current_user, "read", db_test_run.project_id, db):
            raise HTTPException(status_code=403, detail="Not authorized to access this test run")
        
        test_run_env = crud.get_test_run_environments(db, test_run_id=test_run_id)
        if not test_run_env:
            raise HTTPException(status_code=404, detail="Environment snapshot not found for this test run")
        
        return test_run_env[0]

    @app.put("/test-runs/{test_run_id}", response_model=schemas.TestRun)
    def update_test_run(test_run_id: int, test_run: schemas.TestRunUpdate, db: Session = Depends(get_db), current_user: schemas.User = Depends(get_current_active_user)):
        # First get the test run to check project access
        db_test_run = crud.get_test_run(db, test_run_id=test_run_id)
        if db_test_run is None:
            raise HTTPException(status_code=404, detail="Test run not found")
        
        # Check if user has permission to update this test run's project
        if not rbac.has_permission(current_user, "write", db_test_run.project_id, db):
            raise HTTPException(status_code=403, detail="Not authorized to update this test run")

        changed_fields = test_run.model_dump(exclude_unset=True)
        old_assignee_id = db_test_run.assigned_to
        became_completed = changed_fields.get("status") == "completed" and db_test_run.status != "completed"
        assignee = None
        _validate_test_run_scope(
            db,
            project_id=db_test_run.project_id,
            test_plan_id=changed_fields.get("test_plan_id", db_test_run.test_plan_id),
            milestone_id=changed_fields.get("milestone_id", db_test_run.milestone_id),
            environment_id=changed_fields.get("environment_id", db_test_run.environment_id),
            schedule_id=changed_fields.get("schedule_id", db_test_run.schedule_id),
        )
        if "assigned_to" in changed_fields:
            assignee = _validate_test_run_assignee(db, changed_fields.get("assigned_to"), db_test_run.project_id)

        # Cross-field check against effective (merged) dates, not just fields
        # present in this payload.
        effective_started = changed_fields.get("started_at", db_test_run.started_at)
        effective_completed = changed_fields.get("completed_at", db_test_run.completed_at)
        if changed_fields.get("status") == "completed" and test_run.completed_at is None:
            effective_completed = None  # will be auto-stamped below
        if effective_started is not None and effective_completed is not None:
            _s = effective_started.replace(tzinfo=None) if effective_started.tzinfo else effective_started
            _c = effective_completed.replace(tzinfo=None) if effective_completed.tzinfo else effective_completed
            if _c < _s:
                raise HTTPException(status_code=400, detail="completed_at must not be before started_at")

        # Explicit completed_at:null must not suppress the auto-stamp — but
        # only stamp on the transition into completed. Re-submitting
        # status="completed" for an already-completed run (e.g. a rename that
        # echoes the status back) must not overwrite the original stamp.
        if became_completed and test_run.completed_at is None:
            test_run.completed_at = datetime.now(timezone.utc)
        elif changed_fields.get("status") in {"pending", "running", "in_progress"} and "completed_at" not in changed_fields:
            test_run.completed_at = None
        
        # Perform the update
        db_test_run = crud.update_test_run(db, test_run_id=test_run_id, test_run=test_run)
        _attach_test_run_progress(db, [db_test_run])

        # Update TestRunEnvironment snapshot if environment_id changed
        if "environment_id" in changed_fields:
            try:
                # Delete old snapshot if exists
                old_snapshots = crud.get_test_run_environments(db, test_run_id=test_run_id)
                for old_snapshot in old_snapshots:
                    db.delete(old_snapshot)
                
                # Create new snapshot if environment_id is provided
                if db_test_run.environment_id:
                    environment = db.query(models.ExecutionEnvironment).filter(
                        models.ExecutionEnvironment.id == db_test_run.environment_id
                    ).first()
                    if environment:
                        test_run_env_data = {
                            "test_run_id": db_test_run.id,
                            "environment_id": db_test_run.environment_id,
                            "config_snapshot": {
                                "name": environment.name,
                                "description": environment.description,
                                "environment_type": environment.environment_type,
                                "config_data": environment.config_data,
                            } if environment.config_data else {
                                "name": environment.name,
                                "description": environment.description,
                                "environment_type": environment.environment_type,
                            },
                            "build_snapshot": {
                                "updated_at": datetime.now(timezone.utc).isoformat(),
                                "test_run_name": db_test_run.name,
                            }
                        }
                        crud.create_test_run_environment(db=db, test_run_environment=test_run_env_data)
                db.commit()
            except Exception as e:
                db.rollback()
                logger.error(f"Failed to update test run environment snapshot: {e}")
                raise

        # One batch for the save: a user who is both the new assignee and the
        # milestone owner of a just-completed run gets a single row (the
        # higher-priority assignment), not two.
        batch = notification_engine.NotificationBatch()
        if "assigned_to" in changed_fields and db_test_run.assigned_to != old_assignee_id:
            _notify_test_run_assignee(db, db_test_run, current_user, assignee, batch=batch)

        # Notify milestone owner when test run completes
        if became_completed:
            _notify_milestone_owner(db, db_test_run, current_user, batch=batch)
        batch.flush(db)

        # Create audit trail
        try:
            from ..services.audit_service import get_audit_service
            from ..schemas_audit import AuditTrailCreate
            from ..models import AuditAction, EntityType
            audit_service = get_audit_service(db)
            audit_data = AuditTrailCreate(
                user_id=current_user.id if current_user else None,
                action=AuditAction.UPDATE.value,
                entity_type=EntityType.TEST_RUN.value,
                entity_id=db_test_run.id,
                project_id=db_test_run.project_id,
                description=f"Test run updated: {db_test_run.name or 'Untitled'}",
            )
            audit_service.create_audit_trail(audit_data)
        except Exception as e:
            logger.warning(f"Failed to create audit trail for test run update: {e}")
        
        return db_test_run

    @app.put("/test-runs/{test_run_id}/assign", response_model=schemas.TestRun)
    def assign_test_run(
        test_run_id: int,
        assignment: schemas.TestRunAssign,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        db_test_run = crud.get_test_run(db, test_run_id=test_run_id)
        if db_test_run is None:
            raise HTTPException(status_code=404, detail="Test run not found")

        if not rbac.has_permission(current_user, "write", db_test_run.project_id, db):
            raise HTTPException(status_code=403, detail="Not authorized to assign this test run")

        assignee = _validate_test_run_assignee(db, assignment.assigned_to, db_test_run.project_id)
        old_assignee_id = db_test_run.assigned_to
        db_test_run = crud.update_test_run(db, test_run_id=test_run_id, test_run=schemas.TestRunUpdate(assigned_to=assignment.assigned_to))
        _attach_test_run_progress(db, [db_test_run])

        if db_test_run.assigned_to != old_assignee_id:
            _notify_test_run_assignee(db, db_test_run, current_user, assignee)

        try:
            from ..services.audit_service import get_audit_service
            from ..schemas_audit import AuditTrailCreate
            from ..models import AuditAction, EntityType
            get_audit_service(db).create_audit_trail(AuditTrailCreate(
                user_id=current_user.id if current_user else None,
                action=AuditAction.UPDATE.value,
                entity_type=EntityType.TEST_RUN.value,
                entity_id=db_test_run.id,
                project_id=db_test_run.project_id,
                description=f"Test run assigned: {db_test_run.name or 'Untitled'}",
            ))
        except Exception as exc:
            logger.warning(f"Failed to create audit trail for test run assignment: {exc}")

        return db_test_run

    @app.post("/test-runs/{test_run_id}/import-results")
    async def import_test_run_results(
        test_run_id: int,
        file: UploadFile = File(...),
        format: Optional[str] = Form(None),
        auto_create: bool = Form(False),
        strict: bool = Form(False),
        build_id: Optional[str] = Form(None, max_length=120),
        commit_sha: Optional[str] = Form(None, max_length=64),
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user),
    ):
        """Import CI test results (JUnit XML or CTRF JSON) into a test run.

        ``format`` may be omitted; it's inferred from the filename and content.
        ``auto_create=true`` attaches matched cases that aren't yet in the run.
        ``strict=true`` rolls everything back and returns 422 (with the full
        summary in the error detail) when any record is unmatched or skipped,
        so a CI job can gate on the HTTP status alone. ``build_id`` /
        ``commit_sha`` are appended to the run description once, for
        traceability. Re-importing the same file is naturally idempotent:
        results are updated in place.
        """
        from ..services.ci_ingestion_service import (
            CIIngestError,
            MAX_PAYLOAD_BYTES,
            SUPPORTED_FORMATS,
            apply_results,
            detect_format,
            parse,
        )

        db_test_run = crud.get_test_run(db, test_run_id=test_run_id)
        if db_test_run is None:
            raise HTTPException(status_code=404, detail="Test run not found")
        if not rbac.has_permission(current_user, "execute", db_test_run.project_id, db):
            raise HTTPException(status_code=403, detail="Not authorized to import results into this test run")

        # Cap the read itself (parse() also enforces this): reading an
        # unbounded upload into memory first would defeat the limit.
        content = await file.read(MAX_PAYLOAD_BYTES + 1)
        if len(content) > MAX_PAYLOAD_BYTES:
            raise HTTPException(status_code=413, detail=f"Uploaded file exceeds the {MAX_PAYLOAD_BYTES} byte limit")
        if not content:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")

        try:
            chosen_format = (format or "").strip().lower() or detect_format(content, file.filename)
        except CIIngestError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if chosen_format not in SUPPORTED_FORMATS:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported format '{chosen_format}'. Supported: {', '.join(SUPPORTED_FORMATS)}",
            )

        try:
            parsed = parse(content, chosen_format)
        except CIIngestError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not parsed:
            raise HTTPException(
                status_code=400,
                detail="No test cases found in file. Check the reporter output format.",
            )

        try:
            db_test_run = crud.lock_test_run_for_results(db, test_run_id)
            if db_test_run is None:
                raise HTTPException(status_code=404, detail="Test run not found")
            summary = apply_results(
                db,
                db_test_run,
                parsed,
                fmt=chosen_format,
                executor_id=current_user.id if current_user else None,
                auto_create=bool(auto_create),
            )

            # Record the CI build once on the run (deduplicated so retries of
            # the same job do not grow the description on every upload).
            ci_notes = []
            if build_id and build_id.strip():
                ci_notes.append(f"build {build_id.strip()}")
            if commit_sha and commit_sha.strip():
                ci_notes.append(f"commit {commit_sha.strip()}")
            if ci_notes:
                note = "CI " + ", ".join(ci_notes)
                description = db_test_run.description or ""
                if note not in description:
                    db_test_run.description = f"{description}\n{note}".strip() if description else note

            if strict and (summary.unmatched or summary.skipped):
                logger.warning(
                    "Strict CI import rejected for run %s: %s unmatched, %s skipped of %s (rolled back)",
                    test_run_id, summary.unmatched, summary.skipped, summary.total,
                )
                raise HTTPException(
                    status_code=422,
                    detail={
                        "message": (
                            f"CI import failed strict checks: {summary.unmatched} unmatched, "
                            f"{summary.skipped} skipped of {summary.total}; nothing was written"
                        ),
                        "summary": summary.to_dict(),
                    },
                )

            if summary.created or summary.updated:
                crud.commit_test_run_results(
                    db, db_test_run,
                    on_completed=partial(_notify_milestone_owner, db, completed_by=current_user),
                )
            else:
                crud.safe_commit(db)
        except Exception:
            db.rollback()
            raise

        try:
            from ..services.audit_service import get_audit_service
            from ..schemas_audit import AuditTrailCreate
            from ..models import AuditAction, EntityType
            audit_service = get_audit_service(db)
            audit_service.create_audit_trail(AuditTrailCreate(
                user_id=current_user.id if current_user else None,
                action=AuditAction.UPDATE.value,
                entity_type=EntityType.TEST_RUN.value,
                entity_id=test_run_id,
                project_id=db_test_run.project_id,
                description=(
                    f"CI results imported ({chosen_format}): "
                    f"{summary.matched} matched, {summary.created} created, "
                    f"{summary.updated} updated, {summary.unmatched} unmatched, "
                    f"{summary.skipped} skipped"
                    + (f", build {build_id.strip()}" if build_id and build_id.strip() else "")
                    + (f", commit {commit_sha.strip()}" if commit_sha and commit_sha.strip() else "")
                ),
            ))
        except Exception as exc:
            logger.warning("Failed to create audit trail for CI import: %s", exc)

        return summary.to_dict()

    @app.delete("/test-runs/{test_run_id}", response_model=schemas.MessageResponse)
    def delete_test_run(test_run_id: int, db: Session = Depends(get_db), current_user: schemas.User = Depends(get_current_active_user)):
        # First get the test run to check project access
        db_test_run = crud.get_test_run(db, test_run_id=test_run_id)
        if db_test_run is None:
            raise HTTPException(status_code=404, detail="Test run not found")
        
        # Check if user has permission to delete this test run's project
        if not rbac.has_permission(current_user, "delete", db_test_run.project_id, db):
            raise HTTPException(status_code=403, detail="Not authorized to delete this test run")
        
        # Store data for audit trail before deletion
        run_id = db_test_run.id
        run_name = db_test_run.name
        project_id = db_test_run.project_id
        
        # Perform the deletion
        db_test_run = crud.delete_test_run(db, test_run_id=test_run_id)
        
        # Create audit trail
        try:
            from ..services.audit_service import get_audit_service
            from ..schemas_audit import AuditTrailCreate
            from ..models import AuditAction, EntityType
            audit_service = get_audit_service(db)
            audit_data = AuditTrailCreate(
                user_id=current_user.id if current_user else None,
                action=AuditAction.DELETE.value,
                entity_type=EntityType.TEST_RUN.value,
                entity_id=run_id,
                project_id=project_id,
                description=f"Test run deleted: {run_name or 'Untitled'}",
            )
            audit_service.create_audit_trail(audit_data)
        except Exception as e:
            logger.warning(f"Failed to create audit trail for test run deletion: {e}")
        
        return {"message": "Test run deleted successfully"}

    @app.put("/test-runs/{test_run_id}/reset-time")
    def reset_test_run_time(
        test_run_id: int,
        db: Session = Depends(get_db),
        current_user: schemas.User = Depends(get_current_active_user)
    ):
        """Reset all timing data for a test run and its test results"""
        # Get the test run
        db_test_run = crud.get_test_run(db, test_run_id=test_run_id)
        if db_test_run is None:
            raise HTTPException(status_code=404, detail="Test run not found")
        
        # Check if user has permission to update this test run's project
        if not rbac.has_permission(current_user, "write", db_test_run.project_id, db):
            raise HTTPException(status_code=403, detail="Not authorized to reset time for this test run")
        
        try:
            # Reset test run timing fields. A completed run whose timestamps
            # are wiped must not stay "completed" with no dates/progress
            # anchor: revert it to pending (result statuses are untouched, so
            # progress still reflects executed results).
            if str(db_test_run.status or "").strip().lower() == "completed":
                db_test_run.status = "pending"
            db_test_run.started_at = None
            db_test_run.completed_at = None
            
            # Reset all test result timing fields for this test run
            test_results = db.query(models.TestResult).filter(
                models.TestResult.test_run_id == test_run_id
            ).all()
            
            for result in test_results:
                result.execution_time = None
                result.execution_started_at = None
                result.execution_state = "idle"
                result.paused_at = None
                result.total_paused_time = 0.0
                result.manual_time_adjustment = 0.0
            
            db.commit()
            
            # Create audit trail
            try:
                from ..services.audit_service import get_audit_service
                from ..schemas_audit import AuditTrailCreate
                from ..models import AuditAction, EntityType
                audit_service = get_audit_service(db)
                audit_data = AuditTrailCreate(
                    user_id=current_user.id if current_user else None,
                    action=AuditAction.UPDATE.value,
                    entity_type=EntityType.TEST_RUN.value,
                    entity_id=db_test_run.id,
                    project_id=db_test_run.project_id,
                    description=f"Test run time reset: {db_test_run.name or 'Untitled'}",
                )
                audit_service.create_audit_trail(audit_data)
            except Exception as e:
                logger.warning(f"Failed to create audit trail for test run time reset: {e}")
            
            return {
                "message": "Test run time reset successfully",
                "test_run_id": test_run_id,
                "test_results_reset": len(test_results)
            }
        except Exception as e:
            db.rollback()
            logger.exception("Failed to reset timing for test run %s", test_run_id)
            raise HTTPException(status_code=500, detail="Failed to reset test run time") from e

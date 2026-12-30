"""Shared analytics, coverage, and traceability helpers."""

import re
from datetime import UTC, datetime
from typing import Any, Iterable

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Query, Session

from .. import models
from .execution_timing import COMPLETED_RESULT_STATUSES


REPORT_DAYS = {"24h": 1, "7d": 7, "30d": 30, "90d": 90}


def upcoming_queries(db: Session, project_id: int) -> tuple[Query, Query, models.Milestone | None]:
    run, case, suite, milestone = models.TestRun, models.TestCase, models.TestSuite, models.Milestone
    # New runs start as pending; scheduled is a legacy status.
    runs = db.query(run).filter(run.project_id == project_id, run.status.in_(("pending", "scheduled")))
    reviews = db.query(case).join(suite).filter(
        suite.project_id == project_id, case.status.in_(("pending_review", "draft")), case.is_deleted.is_not(True),
    )
    upcoming = db.query(milestone).filter(
        milestone.project_id == project_id,
        milestone.target_date >= datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0),
        milestone.status.notin_((models.MilestoneStatus.COMPLETED, models.MilestoneStatus.CANCELLED)),
    ).order_by(milestone.target_date, milestone.id).first()
    return runs, reviews, upcoming


def completed_result() -> Any:
    # Planned run rows can have an executed_at server default even before a test starts.
    return func.lower(func.trim(models.TestResult.status)).in_(COMPLETED_RESULT_STATUSES)


def period_results(db: Session, project_id: int, start: datetime, end: datetime) -> Query:
    """Completed outcomes for live project cases in a half-open time window."""
    result, run = models.TestResult, models.TestRun
    case, suite = models.TestCase, models.TestSuite
    return db.query(result).join(run, run.id == result.test_run_id).join(
        case, case.id == result.test_case_id
    ).join(suite, suite.id == case.test_suite_id).filter(
        run.project_id == project_id, suite.project_id == project_id,
        case.is_deleted.is_not(True), completed_result(),
        result.executed_at >= start, result.executed_at < end,
    )


def daily_results(db: Session, project_id: int, start: datetime, end: datetime) -> list[Any]:
    result = models.TestResult
    day = func.date(result.executed_at)
    return period_results(db, project_id, start, end).with_entities(
        day.label("date"), result.status, func.count(result.id).label("count"),
    ).group_by(day, result.status).all()


def run_cycle_hours(db: Session, project_id: int, start: datetime, end: datetime) -> list[float]:
    run = models.TestRun
    timings = db.query(run.started_at, run.completed_at).filter(
        run.project_id == project_id, run.status.in_(("completed", "passed", "failed")),
        run.completed_at >= start, run.completed_at < end,
        run.completed_at >= run.started_at,
    )
    return [(finish - begin).total_seconds() / 3600 for begin, finish in timings]


def normalize_result_status(status: str | None) -> str:
    status_map = {
        "pass": "passed",
        "passed": "passed",
        "fail": "failed",
        "failed": "failed",
        "block": "blocked",
        "blocked": "blocked",
        "skip": "skipped",
        "skipped": "skipped",
        "not_started": "not_started",
    }
    normalized = str(status or "").strip().lower()
    return status_map.get(normalized, normalized)


def rank_project_test_results(project_id: int) -> Select:
    """Rank results per case using only runs in the requested project."""
    result = models.TestResult
    run = models.TestRun
    return select(
        result.id.label("id"),
        result.test_case_id.label("test_case_id"),
        result.executed_at.label("executed_at"),
        func.lower(func.trim(result.status)).label("status"),
        func.row_number().over(
            partition_by=result.test_case_id,
            order_by=(result.executed_at.is_(None), result.executed_at.desc(), result.created_at.desc(), result.id.desc()),
        ).label("result_rank"),
    ).select_from(result).join(run, run.id == result.test_run_id).where(
        run.project_id == project_id, completed_result(),
    )


def enum_value(value: Any) -> Any:
    return getattr(value, "value", value)


def get_reference_tokens(value: str | None) -> list[str]:
    raw_value = str(value or "")
    tokens = [
        token.strip("()[]{}\"'.,").lower()
        for token in re.split(r"[\s,;|]+", raw_value)
        if token.strip("()[]{}\"'.,")
    ]
    tokens.extend(token.lower() for token in re.findall(r"[a-z]+-\d+", raw_value, flags=re.IGNORECASE))
    return list(dict.fromkeys(tokens))


def add_legacy_reference_links(
    linked_test_case_ids: dict[int, set[int]],
    requirements: list,
    test_cases: list,
    *,
    scope_by_project: bool = False,
) -> None:
    # Index every test case token once. The previous nested loop re-tokenised
    # each test case for every requirement, which is O(requirements * cases)
    # and ran on every dashboard load.
    test_case_ids_by_token: dict[tuple[int | None, str], set[int]] = {}
    for test_case in test_cases:
        test_case_id = getattr(test_case, "id", None)
        if test_case_id is None:
            continue
        project_id = test_case.project_id if scope_by_project else None
        for token in get_reference_tokens(getattr(test_case, "reference", None)):
            test_case_ids_by_token.setdefault((project_id, token), set()).add(test_case_id)

    for requirement in requirements:
        requirement_id = getattr(requirement, "id", None)
        requirement_key = str(getattr(requirement, "requirement_id", None) or "").lower()
        if requirement_id is None or not requirement_key:
            continue
        project_id = requirement.project_id if scope_by_project else None
        matching_ids = test_case_ids_by_token.get((project_id, requirement_key))
        if matching_ids:
            linked_test_case_ids.setdefault(requirement_id, set()).update(matching_ids)


def _unique_ids(ids: Iterable[int | None]) -> list[int]:
    return list(dict.fromkeys(value for value in ids if value is not None))


def get_linked_requirement_test_case_ids(db: Session, requirement_ids: list[int], project_test_case_ids: list[int]) -> dict[int, set[int]]:
    requirement_ids = _unique_ids(requirement_ids)
    project_test_case_ids = _unique_ids(project_test_case_ids)
    linked_test_case_ids = {requirement_id: set() for requirement_id in requirement_ids}
    if not requirement_ids or not project_test_case_ids:
        return linked_test_case_ids

    traceability_rows = db.query(
        models.TraceabilityMatrix.requirement_id,
        models.TraceabilityMatrix.test_case_id,
    ).filter(
        models.TraceabilityMatrix.requirement_id.in_(requirement_ids),
        models.TraceabilityMatrix.test_case_id.in_(project_test_case_ids),
    ).all()
    association_rows = db.query(
        models.requirement_test_case_links.c.requirement_id,
        models.requirement_test_case_links.c.test_case_id,
    ).filter(
        models.requirement_test_case_links.c.requirement_id.in_(requirement_ids),
        models.requirement_test_case_links.c.test_case_id.in_(project_test_case_ids),
    ).all()

    for requirement_id, test_case_id in traceability_rows + association_rows:
        linked_test_case_ids.setdefault(requirement_id, set()).add(test_case_id)

    return linked_test_case_ids


def build_coverage_report(db: Session, project_id: int, generated: bool = False) -> dict[str, Any]:
    from ..models import TestCase, TestSuite, TestResult, Requirement

    test_suite_ids = _unique_ids(row.id for row in db.query(TestSuite.id).filter(TestSuite.project_id == project_id).all())
    test_cases_query = db.query(TestCase).filter(TestCase.test_suite_id.in_(test_suite_ids), TestCase.is_deleted.is_not(True))
    test_cases = test_cases_query.all() if test_suite_ids else []
    test_case_ids = _unique_ids(test_case.id for test_case in test_cases)
    total_test_cases = len(test_cases)

    ranked = rank_project_test_results(project_id).where(TestResult.test_case_id.in_(test_case_ids)).subquery()
    latest = db.query(TestResult.status, TestResult.blocker_reason).join(
        ranked, ranked.c.id == TestResult.id,
    ).filter(ranked.c.result_rank == 1).all() if test_case_ids else []
    normalized_statuses = [normalize_result_status(result.status) for result in latest]
    executed_test_cases = len(latest)
    passed_test_cases = normalized_statuses.count("passed")
    failed_test_cases = normalized_statuses.count("failed")
    blocked_test_cases = normalized_statuses.count("blocked")
    skipped_test_cases = normalized_statuses.count("skipped")
    not_started_cases = max(total_test_cases - executed_test_cases, 0)

    blocker_reason_counts: dict[str, int] = {}
    for result in latest:
        if normalize_result_status(result.status) != "blocked":
            continue
        reason = (getattr(result, "blocker_reason", None) or "unspecified").strip().lower() or "unspecified"
        blocker_reason_counts[reason] = blocker_reason_counts.get(reason, 0) + 1

    requirements = db.query(Requirement).filter(Requirement.project_id == project_id).all()
    total_requirements = len(requirements)
    requirement_ids = _unique_ids(requirement.id for requirement in requirements)
    linked_test_case_ids = get_linked_requirement_test_case_ids(db, requirement_ids, test_case_ids)
    add_legacy_reference_links(linked_test_case_ids, requirements, test_cases)
    covered_requirements = len([requirement_id for requirement_id, linked_ids in linked_test_case_ids.items() if linked_ids])
    coverage_percentage = (covered_requirements / total_requirements * 100) if total_requirements else 0

    linked_requirement_ids = {requirement_id for requirement_id, linked_ids in linked_test_case_ids.items() if linked_ids}
    priority_order = ["critical", "high", "medium", "low"]
    present_priorities = []
    for requirement in requirements:
        name = str(enum_value(requirement.priority) or "").strip().lower()
        if name and name not in present_priorities:
            present_priorities.append(name)
    priority_names = sorted(
        present_priorities,
        key=lambda name: priority_order.index(name) if name in priority_order else len(priority_order),
    ) or priority_order
    priority_coverage = {}
    for priority_name in priority_names:
        priority_requirements = [
            requirement for requirement in requirements
            if str(enum_value(requirement.priority) or "").strip().lower() == priority_name
        ]
        covered_priority = len([
            requirement for requirement in priority_requirements
            if requirement.id in linked_requirement_ids
        ])
        total_priority = len(priority_requirements)
        priority_coverage[priority_name] = {
            "coverage": round((covered_priority / total_priority) * 100, 2) if total_priority else 0,
            "covered": covered_priority,
            "total": total_priority,
        }

    now = datetime.now(UTC)
    return {
        "id": f"COV-{now.strftime('%Y%m%d%H%M%S%f')}" if generated else "COV-DYNAMIC",
        "title": f"Coverage Report - {now.strftime('%Y-%m-%d')}" if generated else "Current Coverage Report",
        "generated_at": now.isoformat(),
        "coverage_percentage": round(coverage_percentage, 2),
        "total_requirements": total_requirements,
        "covered_requirements": covered_requirements,
        "test_cases_count": total_test_cases,
        "executed_tests": executed_test_cases,
        "report_data": {
            "by_priority": priority_coverage,
            # All statuses share the total-cases denominator so the breakdown
            # composes to 100% instead of mixing executed/total bases.
            "by_status": {
                "passed": round((passed_test_cases / total_test_cases * 100) if total_test_cases else 0, 2),
                "failed": round((failed_test_cases / total_test_cases * 100) if total_test_cases else 0, 2),
                "blocked": round((blocked_test_cases / total_test_cases * 100) if total_test_cases else 0, 2),
                "skipped": round((skipped_test_cases / total_test_cases * 100) if total_test_cases else 0, 2),
                "not_started": round((not_started_cases / total_test_cases * 100) if total_test_cases else 0, 2),
            },
            "blocked_count": blocked_test_cases,
            "blocker_reasons": blocker_reason_counts,
        },
    }

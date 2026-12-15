"""CI ingestion short-key matching, key resolver, and strict-mode import.

Covers the automation convention: ``[TC-007]`` name tokens and the ``tc_key``
property are per-project sequence keys (optionally scoped ``P<project>-TC-007``),
``automation_key``/``external_key`` properties match the ``external_key``
custom field, and the legacy ``tc_id`` property stays a global id. The three
must never be conflated.
"""

import xml.etree.ElementTree as ET

import pytest

from conftest import make_http_client, seed_admin_project_member
from app.services.ci_ingestion_service import (
    ParsedResult,
    apply_results,
    parse,
    resolve_test_case_keys,
)


# ---------------------------------------------------------------------------
# Seeding helpers (service-level tests)
# ---------------------------------------------------------------------------

PROJECT_ID = 2


def _seed(db):
    from app import models

    db.add(models.User(id=1, username="u1", email="u@x.com", hashed_password="x", full_name="U One"))
    db.add(models.Project(id=PROJECT_ID, name="P2", owner_id=1))
    db.add(models.TestSuite(id=2, name="S2", project_id=PROJECT_ID))
    db.flush()

    def case(case_id, seq, title, **kw):
        entity = models.TestCase(
            id=case_id, project_seq=seq, title=title, test_suite_id=2,
            status=kw.pop("status", "active"), priority="high", test_type="automation", **kw,
        )
        db.add(entity)
        db.flush()
        return entity

    # seq 7 owned by global id 100; global id 7 owned by seq 3 — the pair that
    # proves tc_key (sequence) and tc_id (global) are different namespaces.
    seq_case = case(100, 7, "Login works", reference="AUTH-7")
    global_case = case(7, 3, "Global seven")
    checkout = case(101, 8, "Checkout")
    deleted = case(102, 9, "Old case", status="active")
    deleted.is_deleted = True
    archived = case(103, 10, "Archived case", status="archived")
    dup_ref_a = case(104, 12, "Dup ref A", reference="DUP-1")
    dup_ref_b = case(105, 13, "Dup ref B", reference="DUP-1")
    dup_key_a = case(106, 14, "Dup key A")
    dup_key_b = case(107, 15, "Dup key B")
    db.flush()

    definition = models.CustomFieldDefinition(
        name="External Key", slug="external_key",
        field_type=models.CustomFieldType.TEXT, project_id=PROJECT_ID,
    )
    db.add(definition)
    db.flush()
    for entity, value in [
        (checkout, "tests/checkout.spec.ts::pay"),
        (dup_key_a, "tests/dup.spec.ts::same"),
        (dup_key_b, "tests/dup.spec.ts::same"),
    ]:
        db.add(models.CustomFieldValue(
            field_definition_id=definition.id, test_case_id=entity.id, value=value,
        ))
    db.commit()
    return {
        "seq_case": seq_case, "global_case": global_case, "checkout": checkout,
        "deleted": deleted, "archived": archived,
        "dup_ref_a": dup_ref_a, "dup_ref_b": dup_ref_b,
    }


def _run(db, run_id=50, case_ids=()):
    from app import models

    run = models.TestRun(id=run_id, name="CI run", project_id=PROJECT_ID)
    db.add(run)
    db.flush()
    for case_id in case_ids:
        db.add(models.TestResult(test_run_id=run_id, test_case_id=case_id, status="not_started"))
    db.commit()
    return run


def _record(db, seed, parsed, auto_create=True):
    run = _run(db)
    summary = apply_results(db, run, parsed, fmt="ctrf", executor_id=1, auto_create=auto_create)
    db.commit()
    return run, summary


# ---------------------------------------------------------------------------
# Parsing: explicit key properties
# ---------------------------------------------------------------------------

def test_junit_properties_extract_tc_key_and_automation_key():
    xml = b"""<?xml version="1.0"?>
    <testsuites><testsuite name="s">
      <testcase classname="auth" name="login works" time="0.5">
        <properties>
          <property name="tc_key" value="P2-TC-007"/>
          <property name="automation_key" value="tests/auth.spec.ts::login"/>
          <property name="tc_id" value="100"/>
        </properties>
      </testcase>
    </testsuite></testsuites>"""
    [record] = parse(xml, "junit")
    assert record.explicit_case_key == "P2-TC-007"
    assert record.explicit_automation_key == "tests/auth.spec.ts::login"
    assert record.explicit_case_id == 100


def test_playwright_junit_annotations_supply_camelcase_property_keys():
    """Playwright emits annotations verbatim as JUnit properties.

    ``test.info().annotations.push({type: 'tcKey', description: 'TC-007'})``
    becomes ``<property name="tcKey" value="TC-007"/>``; the collector
    lower-cases names, so camelCase spellings must match too.
    """
    xml = b"""<?xml version="1.0"?>
    <testsuites id="" name="" tests="1" failures="0" skipped="0" time="1">
      <testsuite name="auth.spec.ts" tests="1" failures="0" skipped="0" errors="0" time="1">
        <testcase name="Authentication API \\u203a logs in an operator" classname="auth.spec.ts" time="0.3">
          <properties>
            <property name="tcKey" value="P2-TC-007"/>
            <property name="automationKey" value="tests/auth.spec.ts::login"/>
          </properties>
        </testcase>
      </testsuite>
    </testsuites>"""
    [record] = parse(xml, "junit")
    assert record.explicit_case_key == "P2-TC-007"
    assert record.explicit_automation_key == "tests/auth.spec.ts::login"


def test_ctrf_lowercase_extra_keys_are_accepted():
    import json

    payload = json.dumps({"results": {"tests": [{
        "name": "login works", "status": "passed",
        "extra": {"tckey": "TC-007", "externalkey": "tests/auth.spec.ts::login"},
    }]}}).encode()
    [record] = parse(payload, "ctrf")
    assert record.explicit_case_key == "TC-007"
    assert record.explicit_automation_key == "tests/auth.spec.ts::login"


def test_ctrf_extra_extracts_tc_key_and_automation_key():
    import json

    payload = json.dumps({"results": {"tests": [{
        "name": "login works", "status": "passed", "duration": 10,
        "extra": {"tcKey": "TC-007", "external_key": "tests/auth.spec.ts::login"},
    }]}}).encode()
    [record] = parse(payload, "ctrf")
    assert record.explicit_case_key == "TC-007"
    assert record.explicit_automation_key == "tests/auth.spec.ts::login"


# ---------------------------------------------------------------------------
# Matching precedence (apply_results)
# ---------------------------------------------------------------------------

def test_tc_key_resolves_by_sequence_not_global_id(mem_db):
    seed = _seed(mem_db)
    _, summary = _record(mem_db, seed, [
        ParsedResult(name="login", explicit_case_key="TC-007"),
        ParsedResult(name="seven", explicit_case_id=7),
    ])
    by_name = {outcome.parsed.name: outcome for outcome in summary.results}
    assert summary.matched == 2
    assert by_name["login"].test_case_id == seed["seq_case"].id == 100
    assert by_name["login"].test_case_key == "P2-TC-007"
    assert by_name["seven"].test_case_id == seed["global_case"].id == 7


def test_scoped_tc_key_for_other_project_is_authoritative_miss(mem_db):
    seed = _seed(mem_db)
    _, summary = _record(mem_db, seed, [
        ParsedResult(name="Login works", explicit_case_key="P99-TC-007"),
    ])
    assert summary.unmatched == 1
    assert "different project" in summary.results[0].reason


def test_name_token_scoped_to_other_project_never_falls_back_to_title(mem_db):
    seed = _seed(mem_db)
    # Title would match "Login works" exactly; the foreign-scoped token must win.
    _, summary = _record(mem_db, seed, [
        ParsedResult(name="[P99-TC-7] Login works"),
    ])
    assert summary.unmatched == 1
    assert "different project" in summary.results[0].reason


def test_name_token_matches_sequence_and_reports_scoped_key(mem_db):
    seed = _seed(mem_db)
    run, summary = _record(mem_db, seed, [
        ParsedResult(name="[TC-007] login with valid credentials"),
    ])
    assert summary.matched == 1
    outcome = summary.results[0]
    assert outcome.test_case_id == seed["seq_case"].id
    assert outcome.test_case_key == "P2-TC-007"
    assert outcome.project_seq == 7
    from app import models
    result = mem_db.query(models.TestResult).filter_by(test_run_id=run.id).one()
    assert result.status == "pass"


def test_playwright_junit_report_parses_and_matches(mem_db):
    """Real Playwright 1.56 JUnit shape: title-path names joined with \\u203a,
    annotations as properties, CDATA system-out, skipped element, and a
    flaky-then-passed test whose failed attempt is a nested flakyFailure
    element (not a testcase) when includeRetries is on.
    """
    seed = _seed(mem_db)
    xml = """<?xml version="1.0"?>
    <testsuites id="" name="" tests="4" failures="1" skipped="1" time="2">
      <testsuite name="auth.spec.ts" timestamp="2026-01-01T00:00:00.000Z" hostname="api" tests="2" failures="0" skipped="0" time="1" errors="0">
        <testcase name="Authentication API › [P2-TC-007] logs in an operator" classname="auth.spec.ts" time="0.3">
          <system-out><![CDATA[login ok]]></system-out>
        </testcase>
        <testcase name="Authentication API › [TC-003] global seven" classname="auth.spec.ts" time="0.4">
          <flakyFailure message="expect failed" type="expect" time="0.2"><stackTrace>stack</stackTrace></flakyFailure>
        </testcase>
      </testsuite>
      <testsuite name="businesses.spec.ts" timestamp="2026-01-01T00:00:00.000Z" hostname="api" tests="2" failures="1" skipped="1" time="1" errors="0">
        <testcase name="Businesses (customers) API › [TC-008] creates a new client" classname="businesses.spec.ts">
          <skipped></skipped>
        </testcase>
        <testcase name="Businesses (customers) API › [TC-999] ghost" classname="businesses.spec.ts" time="0.1">
          <failure message="boom" type="FAILURE">traceback</failure>
        </testcase>
      </testsuite>
    </testsuites>""".encode()

    parsed = parse(xml, "junit")
    # Nested flakyFailure retry entries are not testcases — exactly 4 records.
    assert [record.status for record in parsed] == ["pass", "pass", "skip", "fail"]

    run, summary = _record(mem_db, seed, parsed)
    assert summary.matched == 3
    assert summary.unmatched == 1
    statuses = {result.test_case_id: result.status for result in run.test_results}
    assert statuses[seed["seq_case"].id] == "pass"
    assert statuses[seed["global_case"].id] == "pass"  # flaky attempt ignored, final verdict kept
    assert statuses[seed["checkout"].id] == "skip"


def test_automation_key_matches_external_key_custom_field(mem_db):
    seed = _seed(mem_db)
    _, summary = _record(mem_db, seed, [
        ParsedResult(name="pay", explicit_automation_key="tests/checkout.spec.ts::pay"),
    ])
    assert summary.matched == 1
    assert summary.results[0].test_case_id == seed["checkout"].id


def test_automation_key_miss_is_authoritative_no_title_fallback(mem_db):
    seed = _seed(mem_db)
    # "Login works" is a real title, but the explicit automation key missed.
    _, summary = _record(mem_db, seed, [
        ParsedResult(name="Login works", explicit_automation_key="tests/missing.spec.ts::x"),
    ])
    assert summary.unmatched == 1
    assert "automation key" in summary.results[0].reason.lower()


def test_ambiguous_automation_key_is_unmatched(mem_db):
    seed = _seed(mem_db)
    _, summary = _record(mem_db, seed, [
        ParsedResult(name="dup", explicit_automation_key="tests/dup.spec.ts::same"),
    ])
    assert summary.unmatched == 1
    assert "multiple" in summary.results[0].reason


def test_worst_status_wins_when_records_aggregate(mem_db):
    seed = _seed(mem_db)
    run, summary = _record(mem_db, seed, [
        ParsedResult(name="[TC-007] login pass", status="pass"),
        ParsedResult(name="[TC-007] login retry", status="fail"),
    ])
    assert summary.matched == 2
    [result] = run.test_results
    assert result.status == "fail"


def test_without_auto_create_matched_case_outside_run_is_skipped(mem_db):
    seed = _seed(mem_db)
    _, summary = _record(mem_db, seed, [
        ParsedResult(name="[TC-007] login"),
    ], auto_create=False)
    assert summary.matched == 0
    assert summary.skipped == 1


# ---------------------------------------------------------------------------
# Resolver
# ---------------------------------------------------------------------------

def test_resolver_classifies_every_key_kind(mem_db):
    _seed(mem_db)
    keys = [
        "TC-7",          # resolved (seq)
        "tc-007",        # resolved, same case, different spelling
        "P2-TC-8",       # resolved, correctly scoped
        "P99-TC-7",      # invalid: foreign scope
        "TC-999",        # missing
        "TC-9",          # deleted
        "TC-10",         # resolved but archived
        "7",             # invalid: bare number is ambiguous by design
        "TC-",           # invalid: malformed
        "",              # invalid: empty
        "tests/checkout.spec.ts::pay",  # resolved via automation key
        "tests/dup.spec.ts::same",      # ambiguous automation key
        "AUTH-7",        # resolved via reference
        "(AUTH-7)",      # bracketed reference, same tokenizer rule as CI names
        "DUP-1",         # ambiguous reference
    ]
    result = resolve_test_case_keys(mem_db, PROJECT_ID, keys)
    by_key = {}
    for entry in result["results"]:
        by_key.setdefault(entry["key"], []).append(entry)

    assert result["total"] == len(keys)
    assert by_key["TC-7"][0]["status"] == "resolved"
    assert by_key["TC-7"][0]["test_case_key"] == "P2-TC-007"
    assert by_key["tc-007"][0]["test_case_id"] == by_key["TC-7"][0]["test_case_id"]
    assert by_key["P2-TC-8"][0]["status"] == "resolved"
    assert by_key["P99-TC-7"][0]["status"] == "invalid"
    assert by_key["TC-999"][0]["status"] == "missing"
    assert by_key["TC-9"][0]["status"] == "deleted"
    assert by_key["TC-10"][0]["status"] == "resolved"
    assert by_key["TC-10"][0]["test_case_status"] == "archived"
    assert by_key["7"][0]["status"] == "invalid"
    assert by_key["TC-"][0]["status"] == "invalid"
    assert by_key[""][0]["status"] == "invalid"
    assert by_key["tests/checkout.spec.ts::pay"][0]["matched_by"] == "automation_key"
    assert by_key["tests/dup.spec.ts::same"][0]["status"] == "ambiguous"
    assert by_key["AUTH-7"][0]["matched_by"] == "reference"
    assert by_key["(AUTH-7)"][0]["status"] == "resolved"
    assert by_key["(AUTH-7)"][0]["matched_by"] == "reference"
    assert by_key["DUP-1"][0]["status"] == "ambiguous"

    assert result["archived"] == 1
    assert result["deleted"] == 1
    # Archived case is resolved but excluded from the active list; duplicates
    # (TC-7 / tc-007) collapse to one id, in first-seen order.
    assert result["resolved_test_case_ids"][0] == by_key["TC-7"][0]["test_case_id"]
    assert len(result["resolved_test_case_ids"]) == len(set(result["resolved_test_case_ids"]))
    assert by_key["TC-10"][0]["test_case_id"] in result["resolved_test_case_ids"]
    assert by_key["TC-10"][0]["test_case_id"] not in result["active_test_case_ids"]
    assert by_key["TC-9"][0]["test_case_id"] not in result["resolved_test_case_ids"]


def test_resolver_scoped_prefix_is_case_insensitive(mem_db):
    _seed(mem_db)
    result = resolve_test_case_keys(mem_db, PROJECT_ID, ["p2-tc-7"])
    assert result["results"][0]["status"] == "resolved"


def test_resolve_reallocates_and_warns_on_cross_project_move(mem_db, caplog):
    import logging

    from app import models

    seed = _seed(mem_db)
    mem_db.add(models.TestSuite(id=3, name="Other", project_id=3))
    mem_db.add(models.Project(id=3, name="P3", owner_id=1))
    mem_db.commit()
    case = seed["seq_case"]
    with caplog.at_level(logging.WARNING):
        case.test_suite_id = 3
        mem_db.commit()
    mem_db.refresh(case)
    assert case.project_id == 3
    assert case.project_seq == 1  # first case in project 3
    assert "reallocated" in caplog.text


# ---------------------------------------------------------------------------
# HTTP: resolver endpoint + strict import
# ---------------------------------------------------------------------------

def _seed_http(db, _engine):
    from app import models

    user_id, project_id, extras = seed_admin_project_member(db, _engine)
    suite = models.TestSuite(name="S", project_id=project_id)
    db.add(suite)
    db.flush()
    login = models.TestCase(
        title="Login works", test_suite_id=suite.id, project_seq=7,
        status="active", priority="high", test_type="automation",
    )
    db.add(login)
    db.flush()
    run = models.TestRun(name="CI run", project_id=project_id)
    db.add(run)
    db.flush()
    db.add(models.TestResult(test_run_id=run.id, test_case_id=login.id, status="not_started"))
    db.commit()
    extras.update({"suite_id": suite.id, "login_id": login.id, "run_id": run.id})
    return user_id, project_id, extras


http_client = make_http_client(seed_fn=_seed_http)


def _junit_bytes(*cases):
    suite = ET.Element("testsuite", {"name": "s"})
    for name, failing in cases:
        case = ET.SubElement(suite, "testcase", {"classname": "auth", "name": name})
        if failing:
            ET.SubElement(case, "failure", {"message": "boom"})
    return ET.tostring(suite, encoding="utf-8", xml_declaration=True)


def _result_status(client, case_id):
    from app import models

    db = client.SessionLocal()
    try:
        result = db.query(models.TestResult).filter_by(test_case_id=case_id).one()
        return result.status, result.test_run.description
    finally:
        db.close()


def test_resolver_endpoint(http_client):
    resp = http_client.post(
        f"/projects/{http_client.project_id}/test-cases/resolve",
        json={"keys": ["TC-7", "TC-999", "P99999-TC-7"]},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["resolved"] == 1
    assert body["resolved_test_case_ids"] == [http_client.login_id]
    assert [r["status"] for r in body["results"]] == ["resolved", "missing", "invalid"]


def test_resolver_endpoint_rejects_empty_keys_and_unknown_project(http_client):
    resp = http_client.post(
        f"/projects/{http_client.project_id}/test-cases/resolve", json={"keys": []},
    )
    assert resp.status_code == 422
    resp = http_client.post(
        "/projects/999999/test-cases/resolve", json={"keys": ["TC-1"]},
    )
    assert resp.status_code == 404


def test_import_results_nonstrict_writes_matched_and_reports_unmatched(http_client):
    payload = _junit_bytes(("[TC-007] login works", False), ("[TC-999] ghost", True))
    resp = http_client.post(
        f"/test-runs/{http_client.run_id}/import-results",
        files={"file": ("junit.xml", payload, "application/xml")},
        data={"auto_create": "false"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["matched"] == 1 and body["unmatched"] == 1
    assert body["results"][0]["test_case_key"] == f"P{http_client.project_id}-TC-007"
    status, _ = _result_status(http_client, http_client.login_id)
    assert status == "pass"


def test_import_results_strict_rolls_back_everything(http_client):
    payload = _junit_bytes(("[TC-007] login works", False), ("[TC-999] ghost", True))
    resp = http_client.post(
        f"/test-runs/{http_client.run_id}/import-results",
        files={"file": ("junit.xml", payload, "application/xml")},
        data={"auto_create": "false", "strict": "true"},
    )
    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert "strict" in detail["message"]
    assert detail["summary"]["unmatched"] == 1
    # Nothing was written: the pre-existing result keeps its prior status.
    status, _ = _result_status(http_client, http_client.login_id)
    assert status == "not_started"


def test_import_results_strict_succeeds_when_all_matched(http_client):
    payload = _junit_bytes(("[TC-007] login works", False))
    resp = http_client.post(
        f"/test-runs/{http_client.run_id}/import-results",
        files={"file": ("junit.xml", payload, "application/xml")},
        data={"strict": "true"},
    )
    assert resp.status_code == 200, resp.text
    status, _ = _result_status(http_client, http_client.login_id)
    assert status == "pass"


def test_import_results_records_build_and_commit_once(http_client):
    payload = _junit_bytes(("[TC-007] login works", False))
    for _ in range(2):
        resp = http_client.post(
            f"/test-runs/{http_client.run_id}/import-results",
            files={"file": ("junit.xml", payload, "application/xml")},
            data={"build_id": "build-42", "commit_sha": "abc123"},
        )
        assert resp.status_code == 200, resp.text
    _, description = _result_status(http_client, http_client.login_id)
    assert description.count("CI build build-42, commit abc123") == 1


def test_statistics_pass_rate_and_time_exclude_not_started(http_client):
    """Pass rate is over executed results, matching the report page and the
    milestone/test-plan rollups; a stale execution_time on a not_started row
    must not inflate the total."""
    from app import models

    db = http_client.SessionLocal()
    try:
        result = db.query(models.TestResult).filter_by(test_case_id=http_client.login_id).one()
        result.execution_time = 99  # stale value on a not-started row
        db.commit()
    finally:
        db.close()

    resp = http_client.get(f"/test-runs/{http_client.run_id}/statistics")
    assert resp.status_code == 200, resp.text
    stats = resp.json()
    assert stats["total_tests"] == 1
    assert stats["passed"] == 0
    assert stats["pass_rate"] == 0
    assert stats["execution_time"] == 0

    payload = _junit_bytes(("[TC-007] login works", False))
    resp = http_client.post(
        f"/test-runs/{http_client.run_id}/import-results",
        files={"file": ("junit.xml", payload, "application/xml")},
        data={},
    )
    assert resp.status_code == 200, resp.text
    resp = http_client.get(f"/test-runs/{http_client.run_id}/statistics")
    stats = resp.json()
    assert stats["passed"] == 1
    assert stats["pass_rate"] == 100
    assert stats["execution_time"] != 99


def test_shareable_report_period_uses_db_clock(mem_db):
    """Period windows must be bounded by the DB server clock, not the app
    process clock: DB row timestamps come from ``func.now()`` (DB timezone),
    so bounding them with ``datetime.now()`` in a different process timezone
    silently excluded recent executions and zeroed every KPI."""
    from datetime import timedelta

    from app import models
    from app.routes.analytics_dashboard import _build_shareable_report_content, _db_now

    seed = _seed(mem_db)
    executed_at = _db_now(mem_db) - timedelta(seconds=60)
    run = models.TestRun(id=60, name="CI run", project_id=PROJECT_ID, status="completed")
    mem_db.add(run)
    mem_db.flush()
    run.created_at = executed_at
    run.completed_at = executed_at
    for case, status in [
        (seed["seq_case"], "pass"), (seed["global_case"], "fail"),
        (seed["checkout"], "skip"), (seed["archived"], "pass"),
    ]:
        mem_db.add(models.TestResult(
            test_run_id=run.id, test_case_id=case.id, status=status,
            executed_at=executed_at, execution_time=1.0, execution_state="completed",
        ))
    mem_db.commit()

    content = _build_shareable_report_content(
        mem_db, PROJECT_ID, "release-readiness", "t", "tester",
    )
    assert content["data_available"] is True
    # 4 of the 8 non-deleted cases executed; 2 passed / 1 failed / 1 skipped.
    assert content["kpis"]["coverage_percent"] == 50.0
    assert content["kpis"]["pass_rate_percent"] == 50.0
    assert content["kpis"]["failure_rate_percent"] == 25.0
    assert content["recent_activity"]["tests_executed"] == 4
    assert content["recent_activity"]["test_runs_started"] == 1


def test_record_shareable_report_view_is_atomic_under_stale_read(mem_db):
    """Concurrent opens of one shared link must not lose increments or fail:
    a session holding a stale view_count still increments the latest value."""
    from sqlalchemy.orm import sessionmaker

    from app import models
    from app.crud_modules.notifications_analytics import record_shareable_report_view

    _seed(mem_db)
    report = models.ShareableReport(
        project_id=PROJECT_ID, title="t", report_type="executive",
        report_content={}, share_token="tok123", created_by=1, view_count=0,
    )
    mem_db.add(report)
    mem_db.commit()

    session_factory = sessionmaker(bind=mem_db.get_bind(), expire_on_commit=False)
    stale_session = session_factory()
    other_session = session_factory()
    try:
        stale = stale_session.query(models.ShareableReport).filter_by(id=report.id).one()
        assert stale.view_count == 0
        # A concurrent viewer (separate session/transaction) commits first.
        concurrent = other_session.query(models.ShareableReport).filter_by(id=report.id).one()
        concurrent.view_count = 41
        other_session.commit()
        # The stale session's object still reads 0; recording must increment
        # the latest stored value (42) instead of overwriting it with 1 or
        # failing the transaction.
        record_shareable_report_view(stale_session, stale)
        mem_db.refresh(report)
        assert report.view_count == 42
        assert report.last_viewed is not None
        assert stale.view_count == 42  # expired on commit, reloads fresh
    finally:
        stale_session.close()
        other_session.close()


def test_import_results_rejects_oversized_build_fields(http_client):
    payload = _junit_bytes(("[TC-007] login works", False))
    resp = http_client.post(
        f"/test-runs/{http_client.run_id}/import-results",
        files={"file": ("junit.xml", payload, "application/xml")},
        data={"commit_sha": "x" * 65},
    )
    assert resp.status_code == 422

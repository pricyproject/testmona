"""Integration tests for TQL execute_search, export_search, and value_suggestions.

Every test here needs a real SQLite database session.  The seeded_db and
values_db fixtures come from tests/backend/conftest.py.

Pure compiler / AST tests (no DB) live in tests/backend/unit/test_tql_compiler.py.
"""

from datetime import datetime, timezone

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.services.tql import (
    EvalContext,
    TQLError,
    DEFECT_REGISTRY,
    compile_tql,
    execute_search,
    export_search,
    value_suggestions,
)
from app.services.tql.compiler import _compile_node
from app.services.tql import nodes
from sqlalchemy.dialects import sqlite as sqlite_dialect

from conftest import make_http_client, seed_admin_project_member

client = make_http_client()
member_client = make_http_client(seed_fn=seed_admin_project_member)


CTX = EvalContext(current_user_id=42, now=datetime(2026, 6, 3, tzinfo=timezone.utc))


def _have_lark():
    try:
        import lark  # noqa: F401
        return True
    except ImportError:
        return False


def _sql(clause):
    return str(clause.compile(dialect=sqlite_dialect.dialect(), compile_kwargs={"literal_binds": True}))


def _fresh_db():
    """In-memory SQLite session with all tables created."""
    from app.database import Base
    from app import models  # noqa: F401

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


# ---------------------------------------------------------------------------
# Project scoping (security-critical)
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_execute_search_scopes_to_project(seeded_db):
    res = execute_search(seeded_db, "defects", project_id=1, tql="status = OPEN", context=CTX)
    keys = [r["key"] for r in res["results"]]
    assert keys == ["DEF-1"]


@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_execute_search_current_user(seeded_db):
    ctx = EvalContext(current_user_id=1, now=CTX.now)
    res = execute_search(seeded_db, "defects", project_id=1, tql="assignee = currentUser()", context=ctx)
    assert [r["key"] for r in res["results"]] == ["DEF-1"]


@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_execute_search_testcases_join_scope_and_soft_delete(seeded_db):
    res = execute_search(seeded_db, "test_cases", project_id=1,
                         tql="status = active AND priority = high", context=CTX)
    assert [r["key"] for r in res["results"]] == ["TC-1"]


def test_execute_search_unknown_entity_raises(seeded_db):
    with pytest.raises(TQLError):
        execute_search(seeded_db, "widgets", project_id=1, tql=None, context=CTX)


# ---------------------------------------------------------------------------
# Pagination
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_execute_search_pagination_total_and_offset(seeded_db):
    from app import models

    for i in range(3, 8):
        seeded_db.add(models.Defect(
            id=i, title=f"Bug {i}", defect_id=f"DEF-{i}",
            project_id=1, status=models.DefectStatus.OPEN, reported_by=1,
        ))
    seeded_db.commit()

    page0 = execute_search(seeded_db, "defects", 1, "status = OPEN", CTX, limit=3, offset=0)
    page1 = execute_search(seeded_db, "defects", 1, "status = OPEN", CTX, limit=3, offset=3)

    assert page0["total"] == 6 and page0["count"] == 3 and page0["offset"] == 0
    assert page1["offset"] == 3
    assert set(r["id"] for r in page0["results"]).isdisjoint(r["id"] for r in page1["results"])


# ---------------------------------------------------------------------------
# Export
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_export_search_returns_all_capped(seeded_db):
    entity, rows = export_search(seeded_db, "defects", 1, "status = OPEN", CTX)
    assert entity == "defects"
    assert [r["key"] for r in rows] == ["DEF-1"]
    assert "title" in rows[0] and "status" in rows[0]


# ---------------------------------------------------------------------------
# Value suggestions
# ---------------------------------------------------------------------------

def test_value_suggestions_splits_tags_and_scopes_to_project(values_db):
    assert value_suggestions(values_db, "defects", "tags", 1, "") == ["api", "auth", "login", "ui"]
    assert value_suggestions(values_db, "defects", "tags", 1, "au") == ["auth"]
    assert "leaked-tag" not in value_suggestions(values_db, "defects", "tags", 1, "")


def test_value_suggestions_distinct_text_field(values_db):
    assert value_suggestions(values_db, "defects", "environment", 1, "") == ["prod", "staging"]


def test_value_suggestions_ignores_non_suggest_fields(values_db):
    assert value_suggestions(values_db, "defects", "description", 1, "x") == []


def test_value_suggestions_limit_applies_after_sorting():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    # Inserted reverse-alphabetically: an unordered LIMIT would keep env19..env15.
    for i in range(20):
        db.add(models.Defect(id=100 + i, title=f"t{i}", defect_id=f"DEF-{100 + i}",
                             project_id=1, reported_by=1, environment=f"env{19 - i:02d}"))
    db.commit()
    assert value_suggestions(db, "defects", "environment", 1, "", limit=5) == \
        ["env00", "env01", "env02", "env03", "env04"]
    # Field names are case-insensitive here too.
    assert value_suggestions(db, "defects", "ENVIRONMENT", 1, "env1", limit=3) == \
        ["env10", "env11", "env12"]


def test_value_suggestions_unknown_field_raises(values_db):
    with pytest.raises(TQLError):
        value_suggestions(values_db, "defects", "bogus", 1, "")


def test_value_suggestions_dedups_case_variants(values_db):
    from app import models
    values_db.add(models.Defect(id=50, title="case", defect_id="DEF-50", project_id=1,
                                reported_by=1, environment="Prod"))
    values_db.commit()
    result = value_suggestions(values_db, "defects", "environment", 1, "")
    assert [v.lower() for v in result] == ["prod", "staging"]


# ---------------------------------------------------------------------------
# Tag membership (requires full query round-trip)
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_tag_eq_finds_row_with_multiple_tags():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=2, name="P2", owner_id=1))
    db.add(models.Requirement(id=3, title="Auth", requirement_id="REQ-3", project_id=2,
                              created_by=1, tags="security,login"))
    db.add(models.Requirement(id=4, title="Other", requirement_id="REQ-4", project_id=2,
                              created_by=1, tags="ui, security-audit"))
    db.commit()

    def keys(tql):
        return [r["key"] for r in execute_search(db, "requirements", 2, tql, CTX)["results"]]

    assert keys('tags = "security"') == ["REQ-3"]
    assert keys('tags = "login"') == ["REQ-3"]
    assert keys('tags = "security-audit"') == ["REQ-4"]


# ---------------------------------------------------------------------------
# TestResult / execution synonym search (requires full round-trip)
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_execution_status_search_matches_synonyms_end_to_end():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    db.add(models.TestSuite(id=1, name="S1", project_id=1))
    db.add(models.TestCase(id=1, title="TC", test_suite_id=1, status="active"))
    db.add(models.TestRun(id=1, name="R1", project_id=1))
    db.add(models.TestResult(id=1, test_case_id=1, test_run_id=1, status="skip"))
    db.add(models.TestResult(id=2, test_case_id=1, test_run_id=1, status="skipped"))
    db.add(models.TestResult(id=3, test_case_id=1, test_run_id=1, status="pending"))
    db.add(models.TestResult(id=4, test_case_id=1, test_run_id=1, status="pass"))
    db.commit()

    def keys(tql):
        return sorted(r["key"] for r in execute_search(db, "test_executions", 1, tql, CTX)["results"])

    assert keys('status = "skipped"') == ["EX-1", "EX-2"]
    assert keys('status = skip') == ["EX-1", "EX-2"]
    assert keys('status = not_started') == ["EX-3"]
    assert keys('status = "not started"') == ["EX-3"]
    assert keys('status = pending') == ["EX-3"]
    assert keys('status = passed') == ["EX-4"]


@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_test_executions_map_to_test_results_and_scope_via_run():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="me", email="me@x.com", hashed_password="x", full_name="Me"))
    db.add(models.User(id=2, username="other", email="o@x.com", hashed_password="x", full_name="Other"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    db.add(models.Project(id=2, name="P2", owner_id=1))
    db.add(models.TestSuite(id=1, name="S1", project_id=1))
    db.add(models.TestCase(id=1, title="Login TC", test_suite_id=1, status="active"))
    db.add(models.TestRun(id=1, name="R1", project_id=1))
    db.add(models.TestRun(id=2, name="R2", project_id=2))
    db.add(models.TestResult(id=1, test_case_id=1, test_run_id=1, executed_by=1, status="pass"))
    db.add(models.TestResult(id=2, test_case_id=1, test_run_id=1, executed_by=2, status="fail"))
    db.add(models.TestResult(id=3, test_case_id=1, test_run_id=2, executed_by=1, status="pass"))
    db.commit()

    ctx = EvalContext(current_user_id=1, now=CTX.now)
    res = execute_search(db, "test_executions", 1, "", ctx)
    assert sorted(r["key"] for r in res["results"]) == ["EX-1", "EX-2"]
    assert res["results"][0]["title"] == "Login TC"

    mine = execute_search(db, "test_executions", 1, "executor = currentUser()", ctx)
    assert [r["key"] for r in mine["results"]] == ["EX-1"]

    by_title = execute_search(db, "test_executions", 1, 'title ~ "login"', ctx)
    assert sorted(r["key"] for r in by_title["results"]) == ["EX-1", "EX-2"]


# ---------------------------------------------------------------------------
# Enhanced: empty-TQL returns all project rows
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_empty_tql_returns_all_project_defects(seeded_db):
    """An empty TQL string should return all defects for the given project."""
    res = execute_search(seeded_db, "defects", project_id=1, tql="", context=CTX)
    assert res["total"] >= 1
    for row in res["results"]:
        assert row["key"].startswith("DEF-")


@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_cross_project_isolation_requirements(seeded_db):
    """Requirements from project 2 must never appear in project 1 results."""
    from app import models

    seeded_db.add(models.Requirement(id=10, title="P2 req", requirement_id="REQ-10",
                                     project_id=2, created_by=1))
    seeded_db.add(models.Requirement(id=11, title="P1 req", requirement_id="REQ-11",
                                     project_id=1, created_by=1))
    seeded_db.commit()

    res = execute_search(seeded_db, "requirements", project_id=1, tql="", context=CTX)
    keys = [r["key"] for r in res["results"]]
    assert "REQ-11" in keys
    assert "REQ-10" not in keys


# ---------------------------------------------------------------------------
# NULL / empty-string semantics (requires full round-trip)
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_is_empty_counts_empty_string_and_ne_keeps_null_rows():
    """Forms submit unset text inputs as "" — IS EMPTY must treat '' like NULL,
    and != must agree with NOT IN about rows whose field is unset."""
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    db.add(models.Defect(id=1, title="tagged", defect_id="DEF-1", project_id=1,
                         reported_by=1, tags="security", environment="staging"))
    db.add(models.Defect(id=2, title="blank tags", defect_id="DEF-2", project_id=1,
                         reported_by=1, tags="", environment=None))
    db.add(models.Defect(id=3, title="null tags", defect_id="DEF-3", project_id=1,
                         reported_by=1, tags=None, environment="prod"))
    db.commit()

    def keys(tql):
        return sorted(r["key"] for r in execute_search(db, "defects", 1, tql, CTX)["results"])

    assert keys("tags IS EMPTY") == ["DEF-2", "DEF-3"]
    assert keys("tags IS NOT EMPTY") == ["DEF-1"]
    # != and NOT IN must agree: the unset-environment row "is not staging".
    assert keys("environment != staging") == ["DEF-2", "DEF-3"]
    assert keys("environment NOT IN (staging)") == ["DEF-2", "DEF-3"]


@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_not_matches_null_rows_like_direct_negations():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    db.add(models.Defect(id=1, title="open", defect_id="DEF-1", project_id=1,
                         reported_by=1, status=models.DefectStatus.OPEN, environment="staging"))
    db.add(models.Defect(id=2, title="unset", defect_id="DEF-2", project_id=1,
                         reported_by=1, status=None, environment=None,
                         description=None))
    db.commit()
    # The Python-side column default turns status=None into OPEN on flush;
    # force a real NULL the way legacy rows could have one.
    from sqlalchemy import text
    db.execute(text("UPDATE defects SET status = NULL WHERE id = 2"))
    db.commit()
    db.expire_all()

    def keys(tql):
        return sorted(r["key"] for r in execute_search(db, "defects", 1, tql, CTX)["results"])

    assert keys("NOT status = OPEN") == keys("status != OPEN") == ["DEF-2"]
    assert keys("NOT (status IN (OPEN))") == ["DEF-2"]
    assert keys('NOT summary ~ "open"') == keys('summary !~ "open"')
    assert keys("NOT environment = staging") == ["DEF-2"]


@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_tag_membership_is_exact_token_matching():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    db.add(models.Defect(id=1, title="spaced tag", defect_id="DEF-1", project_id=1,
                         reported_by=1, tags="a b, x"))
    db.add(models.Defect(id=2, title="joined tag", defect_id="DEF-2", project_id=1,
                         reported_by=1, tags="ab,y"))
    db.add(models.Defect(id=3, title="two tags", defect_id="DEF-3", project_id=1,
                         reported_by=1, tags="a,b"))
    db.add(models.Defect(id=4, title="empty", defect_id="DEF-4", project_id=1,
                         reported_by=1, tags=""))
    db.add(models.Defect(id=5, title="trailing comma", defect_id="DEF-5", project_id=1,
                         reported_by=1, tags="a,"))
    db.commit()

    def keys(tql):
        return sorted(r["key"] for r in execute_search(db, "defects", 1, tql, CTX)["results"])

    # Spaces inside a token are significant: "a b" != "ab".
    assert keys('tags = "a b"') == ["DEF-1"]
    assert keys('tags = "ab"') == ["DEF-2"]
    # A comma-bearing token spans two stored tags and must not match.
    assert keys('tags = "a,b"') == []
    # Empty token == IS EMPTY (blank), not dangling-comma rows.
    assert keys('tags = ""') == ["DEF-4"]
    assert keys('tags IN ("ab", "a b")') == ["DEF-1", "DEF-2"]


@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_testcase_keyword_fields_cover_stored_values_and_case():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    db.add(models.TestSuite(id=1, name="S1", project_id=1))
    db.add(models.TestCase(id=1, title="legacy", test_suite_id=1, project_id=1,
                           status="Active", priority="HIGH", test_type="Regression"))
    db.add(models.TestCase(id=2, title="review", test_suite_id=1, project_id=1,
                           status="pending_review", priority="low", test_type="smoke"))
    db.commit()

    def keys(tql):
        return sorted(r["key"] for r in execute_search(db, "test_cases", 1, tql, CTX)["results"])

    assert len(keys("status = active")) == 1
    assert len(keys("priority = high")) == 1
    assert keys("type = regression") == keys("status = active")
    assert len(keys("type = smoke")) == 1
    assert len(keys("status = pending_review")) == 1


@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
@pytest.mark.skipif(not _have_lark(), reason="lark not installed")
def test_executions_exclude_deleted_test_cases():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    db.add(models.TestSuite(id=1, name="S1", project_id=1))
    db.add(models.TestCase(id=1, title="alive", test_suite_id=1, project_id=1))
    db.add(models.TestCase(id=2, title="deleted", test_suite_id=1, project_id=1, is_deleted=True))
    db.add(models.TestRun(id=1, name="R1", project_id=1, project_seq=4))
    db.add(models.TestResult(id=1, test_case_id=1, test_run_id=1, status="pass"))
    db.add(models.TestResult(id=2, test_case_id=2, test_run_id=1, status="pass"))
    db.commit()

    res = execute_search(db, "test_executions", 1, "", CTX)
    assert [r["key"] for r in res["results"]] == ["EX-1"]
    assert res["results"][0]["test_run_seq"] == 4


def test_pagination_stable_when_ordering_ties():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    stamp = datetime(2026, 6, 1, 12, 0, 0)
    for i in range(1, 7):
        db.add(models.Defect(id=i, title=f"d{i}", defect_id=f"DEF-{i}", project_id=1,
                             reported_by=1, created_at=stamp))
    db.commit()

    seen = []
    for offset in (0, 2, 4):
        page = execute_search(db, "defects", 1, "ORDER BY created DESC", CTX, limit=2, offset=offset)
        seen += [r["key"] for r in page["results"]]
    assert sorted(seen) == [f"DEF-{i}" for i in range(1, 7)]
    assert len(seen) == len(set(seen))


def test_search_limit_guards(seeded_db):
    with pytest.raises(TQLError):
        execute_search(seeded_db, "defects", 1, "", CTX, limit=-1)
    with pytest.raises(TQLError):
        execute_search(seeded_db, "defects", 1, "", CTX, limit=1, offset=-1)
    with pytest.raises(TQLError):
        export_search(seeded_db, "defects", 1, "", CTX, cap=-1)


def test_key_field_queryable_and_case_insensitive_on_all_entities():
    from app import models

    db = _fresh_db()
    db.add(models.User(id=1, username="u", email="u@x.com", hashed_password="x", full_name="U"))
    db.add(models.Project(id=1, name="P1", owner_id=1))
    db.add(models.TestSuite(id=1, name="S1", project_id=1))
    db.add(models.Defect(id=1, title="d", defect_id="DEF-7", project_id=1, reported_by=1))
    db.add(models.TestCase(id=1, title="tc", test_suite_id=1, project_id=1, project_seq=3))
    db.add(models.TestPlan(id=1, title="tp", project_id=1, project_seq=2, created_by=1))
    db.add(models.TestRun(id=1, name="run", project_id=1))
    db.add(models.TestResult(id=9, test_case_id=1, test_run_id=1, status="pass"))
    db.commit()

    def keys(ent, tql):
        return [r["key"] for r in execute_search(db, ent, 1, tql, CTX)["results"]]

    assert keys("defects", "key = def-7") == ["DEF-7"]
    assert keys("defects", "key IN (def-1, DEF-7)") == ["DEF-7"]
    assert keys("test_cases", "key = tc-3") == ["TC-3"]
    assert keys("test_plans", "key = TP-2") == ["TP-2"]
    assert keys("test_executions", "key = ex-9") == ["EX-9"]


def test_export_of_empty_result_is_header_only_csv(client):
    resp = client.get("/advanced-search/export", params={
        "project_id": client.project_id, "entity": "defects", "tql": "status = CLOSED",
    })
    assert resp.status_code == 200, resp.text
    lines = resp.text.strip().splitlines()
    assert len(lines) == 1
    assert "key" in lines[0] and "title" in lines[0]


def _set_project_features(http_client, features):
    from app import models
    db = http_client.SessionLocal()
    project = db.query(models.Project).filter(models.Project.id == http_client.project_id).first()
    project.features = features
    db.commit()
    db.close()


def test_advanced_search_feature_guard_covers_entities_and_saved(client):
    _set_project_features(client, {"advanced_search": False})
    assert client.get("/advanced-search/entities",
                      params={"project_id": client.project_id}).status_code == 403
    assert client.get("/advanced-search/saved",
                      params={"project_id": client.project_id}).status_code == 403
    resp = client.post("/advanced-search/saved", json={
        "project_id": client.project_id, "name": "x", "entity": "defects", "tql": "status = OPEN",
    })
    assert resp.status_code == 403


def test_saved_search_rejects_disabled_entity_and_blank_name(client):
    _set_project_features(client, {"defects": False})
    resp = client.post("/advanced-search/saved", json={
        "project_id": client.project_id, "name": "x", "entity": "defects", "tql": "status = OPEN",
    })
    assert resp.status_code == 403
    resp = client.post("/advanced-search/saved", json={
        "project_id": client.project_id, "name": "   ", "entity": "requirements", "tql": "",
    })
    assert resp.status_code == 422


def test_saved_search_upsert_is_case_insensitive_and_delete_is_project_scoped(client):
    from app import models

    def save(name, tql):
        return client.post("/advanced-search/saved", json={
            "project_id": client.project_id, "name": name, "entity": "defects", "tql": tql,
        })

    assert save("Mine", "status = OPEN").status_code == 201
    assert save("mine", "status = CLOSED").status_code == 201
    listed = client.get("/advanced-search/saved", params={"project_id": client.project_id}).json()["saved"]
    assert len(listed) == 1 and listed[0]["tql"] == "status = CLOSED"
    saved_id = listed[0]["id"]

    db = client.SessionLocal()
    owner_id = db.query(models.Project).filter(models.Project.id == client.project_id).first().owner_id
    other = models.Project(name="Other", owner_id=owner_id)
    db.add(other)
    db.commit()
    db.refresh(other)
    other_id = other.id
    db.close()

    assert client.request("DELETE", f"/advanced-search/saved/{saved_id}",
                          params={"project_id": other_id}).status_code == 404
    assert client.request("DELETE", f"/advanced-search/saved/{saved_id}",
                          params={"project_id": client.project_id}).status_code == 204
    listed = client.get("/advanced-search/saved", params={"project_id": client.project_id}).json()["saved"]
    assert listed == []


def test_viewer_cannot_create_saved_search(member_client):
    from app import models

    db = member_client.SessionLocal()
    assign = db.query(models.ProjectAssignment).filter(
        models.ProjectAssignment.user_id == member_client.member_id).first()
    assign.role = models.Role.VIEWER
    db.commit()
    db.close()

    member_client.set_current_user(member_client.member_id)
    # Read access still works…
    assert member_client.get("/advanced-search/saved",
                             params={"project_id": member_client.project_id}).status_code == 200
    # …but creating (let alone sharing) a saved search is a write.
    resp = member_client.post("/advanced-search/saved", json={
        "project_id": member_client.project_id, "name": "viewer-saved",
        "entity": "defects", "tql": "status = OPEN", "is_shared": True,
    })
    assert resp.status_code == 403

"""Deleting a test run that has seeded results must remove its dependents.

Regression: the ORM's default cascade tried to NULL test_results.test_run_id
(a NOT NULL column), so DELETE /test-runs/{id} 500'd for any run with results.

Also covers run-status recompute when a case leaves a run: removing the last
not-started result (or deleting its test case) while every remaining result
is completed must flip the run to "completed" instead of leaving it "running"
forever. The session factory uses autoflush=False, so the recompute must
flush the pending write before querying outcomes.
"""

from conftest import make_http_client


client = make_http_client()


def test_delete_run_with_results(client):
    suite = client.post("/test-suites", json={"name": "S", "project_id": client.project_id}).json()
    case = client.post("/test-cases", json={
        "title": "T", "test_suite_id": suite["id"], "test_type": "manual",
    }).json()
    run = client.post("/test-runs", json={"name": "R", "project_id": client.project_id}).json()
    result = client.post("/test-results", json={
        "test_run_id": run["id"], "test_case_id": case["id"], "status": "not_started",
    })
    assert result.status_code == 200, result.text

    deleted = client.delete(f"/test-runs/{run['id']}")
    assert deleted.status_code == 200, deleted.text
    assert client.get(f"/test-runs/{run['id']}").status_code == 404
    # The results endpoint 404s for the now-deleted run rather than listing orphans.
    assert client.get(f"/test-results?test_run_id={run['id']}").status_code == 404


def _running_run_with_one_completed_case(client):
    """Run with two cases: first passed, second not started -> "running"."""
    suite = client.post("/test-suites", json={"name": "S", "project_id": client.project_id}).json()
    cases = [
        client.post("/test-cases", json={
            "title": title, "test_suite_id": suite["id"], "test_type": "manual",
        }).json()
        for title in ("A", "B")
    ]
    run = client.post("/test-runs", json={
        "name": "R", "project_id": client.project_id,
        "test_case_ids": [case["id"] for case in cases],
    }).json()
    results = client.get(f"/test-results?test_run_id={run['id']}").json()
    assert len(results) == 2, results
    passed = client.put(f"/test-results/{results[0]['id']}", json={"status": "pass"})
    assert passed.status_code == 200, passed.text
    run_now = client.get(f"/test-runs/{run['id']}").json()
    assert run_now["status"] == "running", run_now
    return cases, run, results


def test_removing_last_not_started_result_completes_run(client):
    _, run, results = _running_run_with_one_completed_case(client)

    removed = client.delete(f"/test-results/{results[1]['id']}")
    assert removed.status_code == 200, removed.text

    run_now = client.get(f"/test-runs/{run['id']}").json()
    assert run_now["status"] == "completed", run_now
    assert run_now["completed_at"] is not None
    assert run_now["progress_percent"] == 100


def test_deleting_last_not_started_case_completes_run(client):
    cases, run, _ = _running_run_with_one_completed_case(client)

    deleted = client.delete(f"/test-cases/{cases[1]['id']}")
    assert deleted.status_code == 200, deleted.text

    run_now = client.get(f"/test-runs/{run['id']}").json()
    assert run_now["status"] == "completed", run_now
    assert run_now["completed_at"] is not None
    assert run_now["total_tests"] == 1


def test_completing_last_result_completes_and_reopening_reverts_run(client):
    _, run, results = _running_run_with_one_completed_case(client)

    failed = client.put(f"/test-results/{results[1]['id']}", json={"status": "fail"})
    assert failed.status_code == 200, failed.text
    run_now = client.get(f"/test-runs/{run['id']}").json()
    assert run_now["status"] == "completed", run_now
    assert run_now["completed_at"] is not None

    reopened = client.put(f"/test-results/{results[1]['id']}", json={"status": "not_started"})
    assert reopened.status_code == 200, reopened.text
    run_now = client.get(f"/test-runs/{run['id']}").json()
    assert run_now["status"] == "running", run_now
    assert run_now["completed_at"] is None

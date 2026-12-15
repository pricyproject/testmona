"""CI/CD test result ingestion.

Parses JUnit XML and CTRF JSON result files, matches each reported test to
a TestCase in the target Test Run's project, and writes/updates TestResult
rows accordingly. Returns a summary the caller can show to the user.

Matching precedence per CI result:
  1. Explicit automation key from a ``automation_key`` / ``external_key``
     property (JUnit ``<properties>`` or CTRF ``extra``), matched against the
     project's ``external_key`` custom field on test cases. Authoritative:
     a present-but-unmatched key never falls back to title/reference.
  2. Explicit short key from a ``tc_key`` / ``tms_key`` property. ``tc_key``
     is the per-project sequence (``TC-007`` or scoped ``P<project>-TC-007``),
     NOT the global database id — that remains the legacy ``tc_id`` property
     (step 4). Authoritative like step 1.
  3. ``[TC-{seq}]`` token anywhere in the name or classname (optionally
     project-scoped as ``P<project>-TC-{seq}``; a token scoped to another
     project is an authoritative no-match, never a title fallback).
  4. Legacy explicit case id from a ``tc_id`` / ``test_case_id`` property
     (global DB id). Falls through to the fuzzy steps when the id belongs to
     another project, preserving pre-existing emitter behavior.
  5. Reference field equality (case-insensitive) against ``TestCase.reference``.
  6. Title exact match against ``TestCase.title``.

Cases already attached to the run (have a TestResult row) win ties; otherwise
matching is scoped to the run's project.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Iterable, List, Optional, Tuple

from defusedxml import ElementTree as DefusedET
from sqlalchemy.orm import Session, joinedload

from .. import models


# Hard upload limit. JUnit reports beyond a few MB are pathological and almost
# always indicate someone trying to break the parser.
MAX_PAYLOAD_BYTES = 10 * 1024 * 1024  # 10 MB

SUPPORTED_FORMATS = ("junit", "ctrf")

# Maps from external status strings to ResultStatus values used internally.
_JUNIT_PASS = "pass"
_JUNIT_FAIL = "fail"
_JUNIT_SKIP = "skip"
_JUNIT_BLOCK = "block"

_CTRF_STATUS_MAP = {
    "passed": _JUNIT_PASS,
    "pass": _JUNIT_PASS,
    "ok": _JUNIT_PASS,
    "failed": _JUNIT_FAIL,
    "fail": _JUNIT_FAIL,
    "error": _JUNIT_FAIL,
    "broken": _JUNIT_FAIL,
    "skipped": _JUNIT_SKIP,
    "skip": _JUNIT_SKIP,
    "pending": _JUNIT_SKIP,
    "untested": _JUNIT_SKIP,
    "blocked": _JUNIT_BLOCK,
    "block": _JUNIT_BLOCK,
    # CTRF "other" means "neither pass nor fail" — record it as blocked
    # rather than failing the test, since we have no signal it's a defect.
    "other": _JUNIT_BLOCK,
}

# Status precedence for de-duplication when multiple CI records point to the
# same test case (parameterized tests, retries, etc.). Worst wins.
_STATUS_PRIORITY = {_JUNIT_FAIL: 4, _JUNIT_BLOCK: 3, _JUNIT_SKIP: 2, _JUNIT_PASS: 1}

# Cap stored test output to keep the DB lean. Stack traces are commonly the
# big offender. We add a marker so readers know the body was truncated.
_MAX_ACTUAL_RESULT_CHARS = 8000

# Shared tokenizer for splitting reference / name strings into comparable
# tokens. Reused on both indexing and matching paths so a reference like
# ``REQ-001:auth.login`` indexes and matches the same way. Brackets/parens
# included so ``(AUTH-123)`` / ``[AUTH-123]`` match reference ``AUTH-123``.
_TOKEN_SPLIT_RE = re.compile(r"[\s,;|.:()\[\]{}]+")

# Short-key token: optional project scope prefix (``P<project_id>-``, the same
# shape defects use: ``P2-DEF-007``), then ``TC`` + the per-project sequence.
# In ``PAY-TC-7`` the prefix captured is ``PAY`` (rejected for any project
# whose scoped prefix is not ``PAY``); in a bare ``TC-7`` there is no prefix.
_TC_TOKEN_RE = re.compile(r"\[?(?:(?P<prefix>[A-Za-z][A-Za-z0-9]*)-)?TC[-_]?(?P<seq>\d+)\]?", re.IGNORECASE)
_TC_KEY_FULL_RE = re.compile(r"\[?(?:(?P<prefix>[A-Za-z][A-Za-z0-9]*)-)?TC[-_]?(?P<seq>\d+)\]?", re.IGNORECASE)
# JUnit/CTRF property names, by semantics. The three groups are deliberately
# distinct: ``tc_id`` is the legacy GLOBAL database id, ``tc_key`` is the
# per-project short key above, and ``automation_key``/``external_key`` is the
# machine-stable locator stored in the ``external_key`` custom field.
_PROPERTY_KEYS = {"tc_id", "tcid", "test_case_id", "testcase_id", "case_id", "tms_id"}
# The JUnit collector lower-cases property names, and Playwright emits test
# annotations verbatim as property names (``{type: 'tcKey'}`` becomes
# ``<property name="tcKey">``) — so camelCase and hyphen variants must be in
# these sets alongside the snake_case spellings, in lower-cased form.
_TC_KEY_PROPERTY_KEYS = {
    "tc_key", "tms_key", "test_case_key", "testcase_key", "case_key",
    "tckey", "tmskey", "testcasekey", "casekey",
    "tc-key", "tms-key", "test-case-key",
}
_AUTOMATION_KEY_PROPERTY_KEYS = {
    "automation_key", "external_key", "tms_automation_key", "automation_id", "external_id",
    "automationkey", "externalkey", "tmsautomationkey",
    "automation-key", "external-key",
}


def scoped_tc_prefix(project_id: Optional[int]) -> Optional[str]:
    """Project scope prefix for short keys (``P2`` for project 2)."""
    return f"P{project_id}" if project_id else None


def tc_prefix_matches(prefix: Optional[str], project_id: Optional[int]) -> bool:
    """True when a token's prefix is absent or names this exact project."""
    if prefix is None:
        return project_id is not None
    return project_id is not None and prefix.upper() == scoped_tc_prefix(project_id)


def parse_tc_token(text: Optional[str]) -> Tuple[Optional[str], Optional[int]]:
    """Extract ``(prefix, seq)`` from the first TC token in ``text``.

    ``prefix`` is upper-cased (``None`` for bare ``TC-7``); ``seq`` is ``None``
    when no token is present. Zero/negative sequences never parse.
    """
    if not text:
        return None, None
    match = _TC_TOKEN_RE.search(str(text))
    if not match:
        return None, None
    try:
        seq = int(match.group("seq"))
    except (TypeError, ValueError):
        return None, None
    if seq <= 0:
        return None, None
    prefix = match.group("prefix")
    return (prefix.upper() if prefix else None), seq


def canonical_test_case_key(case, project_id: Optional[int]) -> str:
    """Scoped short key for a case: ``P<project>-TC-007``.

    Legacy rows with no ``project_seq`` fall back to the bare key built from
    the global id — the same display rule the frontend ``entityKey`` uses —
    rather than inventing a scoped key that sequence lookup would not find.
    """
    if case is None:
        return ""
    seq = getattr(case, "project_seq", None)
    if seq is None:
        return f"TC-{case.id:03d}"
    prefix = scoped_tc_prefix(project_id)
    return f"{prefix}-TC-{int(seq):03d}" if prefix else f"TC-{int(seq):03d}"


def normalize_automation_key(value) -> str:
    """Canonical form for automation/external keys (case-insensitive, trimmed).

    Matches the normalization the CSV import/export dedupe already uses for
    ``external_key`` values, so a key stored via import matches the same key
    reported by CI.
    """
    return str(value or "").strip().lower()


class CIIngestError(ValueError):
    """Raised for malformed payloads. Mapped to HTTP 400 at the route."""


@dataclass
class ParsedResult:
    """One CI test record after parsing, before matching to a TestCase."""

    name: str
    classname: Optional[str] = None
    status: str = _JUNIT_PASS  # one of pass/fail/skip/block
    duration_seconds: Optional[float] = None
    message: Optional[str] = None
    output: Optional[str] = None
    explicit_case_id: Optional[int] = None
    # Raw ``tc_key`` property value (e.g. ``TC-007`` / ``P2-TC-007``), kept as
    # text so prefix validation can reject a key scoped to another project
    # instead of silently coercing it to a bare sequence number.
    explicit_case_key: Optional[str] = None
    # Raw ``automation_key``/``external_key`` property value.
    explicit_automation_key: Optional[str] = None
    raw_status: Optional[str] = None
    started_at: Optional[datetime] = None

    @property
    def full_name(self) -> str:
        return f"{self.classname}.{self.name}" if self.classname else self.name


@dataclass
class MatchOutcome:
    parsed: ParsedResult
    test_case_id: Optional[int] = None
    # Canonical scoped short key (``P<project>-TC-007``; bare ``TC-007`` for
    # legacy rows with no sequence) so CI logs show the human key a human
    # would grep for, never the global id dressed up as one.
    test_case_key: Optional[str] = None
    project_seq: Optional[int] = None
    test_case_title: Optional[str] = None
    test_result_id: Optional[int] = None
    action: str = "unmatched"  # one of: created, updated, unmatched, skipped
    reason: Optional[str] = None


@dataclass
class IngestSummary:
    format: str
    total: int = 0
    matched: int = 0
    created: int = 0
    updated: int = 0
    unmatched: int = 0
    skipped: int = 0
    results: List[MatchOutcome] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "format": self.format,
            "total": self.total,
            "matched": self.matched,
            "created": self.created,
            "updated": self.updated,
            "unmatched": self.unmatched,
            "skipped": self.skipped,
            "results": [
                {
                    "name": outcome.parsed.full_name,
                    "status": outcome.parsed.status,
                    "raw_status": outcome.parsed.raw_status,
                    "duration_seconds": outcome.parsed.duration_seconds,
                    "test_case_id": outcome.test_case_id,
                    "test_case_key": outcome.test_case_key,
                    "project_seq": outcome.project_seq,
                    "test_case_title": outcome.test_case_title,
                    "test_result_id": outcome.test_result_id,
                    "action": outcome.action,
                    "reason": outcome.reason,
                }
                for outcome in self.results
            ],
        }


def detect_format(content: bytes, filename: Optional[str] = None) -> str:
    """Best-effort format detection from filename extension and content sniffing."""
    if filename:
        lowered = filename.lower()
        if lowered.endswith(".json"):
            return "ctrf"
        if lowered.endswith((".xml", ".junit")):
            return "junit"

    stripped = content.lstrip()
    if not stripped:
        raise CIIngestError("Empty file")
    if stripped[:1] == b"<":
        return "junit"
    if stripped[:1] in (b"{", b"["):
        return "ctrf"
    raise CIIngestError("Could not detect file format. Expected XML or JSON.")


def parse(content: bytes, fmt: str) -> List[ParsedResult]:
    """Parse a payload into a normalized result list."""
    if len(content) > MAX_PAYLOAD_BYTES:
        raise CIIngestError(
            f"File is too large ({len(content)} bytes). Limit is {MAX_PAYLOAD_BYTES} bytes."
        )
    if fmt == "junit":
        return _parse_junit(content)
    if fmt == "ctrf":
        return _parse_ctrf(content)
    raise CIIngestError(f"Unsupported format: {fmt}")


def _parse_junit(content: bytes) -> List[ParsedResult]:
    try:
        root = DefusedET.fromstring(content)
    except DefusedET.ParseError as exc:
        raise CIIngestError(f"Invalid JUnit XML: {exc}") from exc

    # Walk every descendant ``testcase`` regardless of how deeply nested it
    # is (Maven Surefire and a few other emitters wrap testsuites inside
    # testsuites) and regardless of XML namespace.
    cases = [el for el in root.iter() if _strip_ns(el.tag) == "testcase"]
    if not cases and _strip_ns(root.tag) == "testcase":
        # The whole document is a single bare ``testcase`` — unusual, but
        # cheap to accept.
        cases = [root]
    return [_parse_junit_case(case) for case in cases]


def _parse_junit_case(case_elem) -> ParsedResult:
    name = (case_elem.get("name") or "").strip() or "<unnamed>"
    classname = (case_elem.get("classname") or "").strip() or None
    time_str = case_elem.get("time")
    duration = None
    if time_str:
        try:
            duration = float(time_str)
        except (TypeError, ValueError):
            duration = None

    # Status priority: error > failure > skipped > pass.
    status = _JUNIT_PASS
    raw_status = "passed"
    message: Optional[str] = None
    output_parts: List[str] = []
    system_out: Optional[str] = None
    system_err: Optional[str] = None

    for child in case_elem:
        tag = _strip_ns(child.tag)
        if tag in ("failure", "error") and status == _JUNIT_PASS:
            status = _JUNIT_FAIL
            raw_status = tag
            message = (child.get("message") or "").strip() or None
            text_body = (child.text or "").strip() or None
            if text_body:
                output_parts.append(text_body)
        elif tag == "skipped" and status == _JUNIT_PASS:
            status = _JUNIT_SKIP
            raw_status = "skipped"
            message = (child.get("message") or "").strip() or None
        elif tag == "system-out":
            system_out = (child.text or "").strip() or None
        elif tag == "system-err":
            system_err = (child.text or "").strip() or None

    # Some legacy emitters (TestNG, custom) annotate status with an attribute
    # rather than a child element. Honor it as a fallback when no child
    # element produced a non-pass.
    attr_status = (case_elem.get("status") or "").strip().lower()
    if status == _JUNIT_PASS and attr_status in _CTRF_STATUS_MAP:
        mapped = _CTRF_STATUS_MAP[attr_status]
        if mapped != _JUNIT_PASS:
            status = mapped
            raw_status = attr_status

    # Failed/blocked tests benefit from system-out/err being attached too —
    # they're typically the only place a CI run preserves the actual stdout.
    if status != _JUNIT_PASS:
        if system_err:
            output_parts.append(f"[stderr]\n{system_err}")
        if system_out:
            output_parts.append(f"[stdout]\n{system_out}")

    explicit_case_id, explicit_case_key, explicit_automation_key = _explicit_from_junit_properties(case_elem)

    return ParsedResult(
        name=name,
        classname=classname,
        status=status,
        duration_seconds=duration,
        message=message,
        output="\n\n".join(output_parts) if output_parts else None,
        explicit_case_id=explicit_case_id,
        explicit_case_key=explicit_case_key,
        explicit_automation_key=explicit_automation_key,
        raw_status=raw_status,
    )


def _collect_junit_properties(case_elem) -> dict:
    """First value per lower-cased property name from a testcase's properties."""
    props: dict = {}
    for properties in [c for c in case_elem if _strip_ns(c.tag) == "properties"]:
        for prop in properties:
            if _strip_ns(prop.tag) != "property":
                continue
            key = (prop.get("name") or "").strip().lower()
            if key and key not in props:
                props[key] = (prop.get("value") or "").strip()
    return props


def _first_property_value(props: dict, keys) -> Optional[str]:
    wanted = set(keys)
    for key, value in props.items():
        if key in wanted and value:
            return value
    return None


def _explicit_from_junit_properties(case_elem) -> Tuple[Optional[int], Optional[str], Optional[str]]:
    """Derive (global id, tc_key, automation_key) from JUnit properties."""
    props = _collect_junit_properties(case_elem)
    case_id = None
    for key, value in props.items():
        if key in _PROPERTY_KEYS:
            case_id = _coerce_case_id(value)
            if case_id is not None:
                break
    return (
        case_id,
        _first_property_value(props, _TC_KEY_PROPERTY_KEYS),
        _first_property_value(props, _AUTOMATION_KEY_PROPERTY_KEYS),
    )


def _parse_ctrf(content: bytes) -> List[ParsedResult]:
    try:
        document = json.loads(content)
    except json.JSONDecodeError as exc:
        raise CIIngestError(f"Invalid CTRF JSON: {exc}") from exc

    # CTRF places tests at results.tests. Allow a flat array as a convenience.
    tests: Iterable[dict]
    if isinstance(document, dict):
        results_node = document.get("results")
        if isinstance(results_node, dict):
            tests = results_node.get("tests") or []
        else:
            tests = document.get("tests") or []
    elif isinstance(document, list):
        tests = document
    else:
        raise CIIngestError("CTRF payload must be an object or array of tests.")

    parsed: List[ParsedResult] = []
    for entry in tests:
        if not isinstance(entry, dict):
            continue
        raw_status = str(entry.get("status") or "").strip().lower() or "other"
        status = _CTRF_STATUS_MAP.get(raw_status)
        if status is None:
            # Truly unknown statuses (not even ``other``): treat as blocked
            # rather than fail so we don't manufacture false defects.
            status = _JUNIT_BLOCK

        duration_ms = entry.get("duration")
        duration_seconds: Optional[float] = None
        if isinstance(duration_ms, (int, float)) and duration_ms >= 0:
            duration_seconds = float(duration_ms) / 1000.0

        extra = entry.get("extra") if isinstance(entry.get("extra"), dict) else {}
        explicit_case_id = _coerce_case_id(
            _first_present(extra, entry, ("tcId", "tc_id", "tcid", "test_case_id", "testcase_id", "case_id", "caseId", "tms_id", "tmsId"))
        )
        explicit_case_key = _first_present(
            extra, entry,
            ("tcKey", "tc_key", "tckey", "tc-key", "tmsKey", "tms_key", "tmskey", "testCaseKey", "test_case_key", "testcase_key", "testcasekey", "caseKey", "case_key", "casekey"),
        )
        explicit_case_key = str(explicit_case_key).strip() if explicit_case_key is not None else None
        explicit_automation_key = _first_present(
            extra, entry,
            ("automationKey", "automation_key", "automationkey", "automation-key", "externalKey", "external_key", "externalkey", "external-key", "tmsAutomationKey", "tmsautomationkey", "automationId", "automationid", "externalId", "externalid"),
        )
        explicit_automation_key = str(explicit_automation_key).strip() if explicit_automation_key is not None else None

        # CTRF ``start`` is an epoch-millisecond timestamp. Convert it so the
        # imported result reflects when the test actually ran in CI.
        started_at: Optional[datetime] = None
        start_value = entry.get("start")
        if isinstance(start_value, (int, float)) and start_value > 0:
            try:
                started_at = datetime.fromtimestamp(start_value / 1000.0, tz=timezone.utc)
            except (OverflowError, OSError, ValueError):
                started_at = None

        parsed.append(ParsedResult(
            name=str(entry.get("name") or "<unnamed>").strip(),
            classname=str(entry.get("suite") or entry.get("classname") or "").strip() or None,
            status=status,
            duration_seconds=duration_seconds,
            message=(entry.get("message") or None),
            output=_join_outputs(entry.get("trace"), entry.get("stdout"), entry.get("stderr")),
            explicit_case_id=explicit_case_id,
            explicit_case_key=explicit_case_key or None,
            explicit_automation_key=explicit_automation_key or None,
            raw_status=raw_status,
            started_at=started_at,
        ))
    return parsed


def _coerce_case_id(value) -> Optional[int]:
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    text = str(value).strip()
    if not text:
        return None
    match = _TC_TOKEN_RE.search(text)
    if match:
        try:
            extracted = int(match.group("seq"))
        except ValueError:
            return None
        return extracted if extracted > 0 else None
    if text.isdigit():
        try:
            extracted = int(text)
        except ValueError:
            return None
        return extracted if extracted > 0 else None
    return None


def _first_present(first: dict, second: dict, keys: tuple) -> Optional[object]:
    for d in (first, second):
        if not isinstance(d, dict):
            continue
        for key in keys:
            value = d.get(key)
            if value is not None and str(value).strip() != "":
                return value
    return None


def _join_outputs(*parts) -> Optional[str]:
    texts = [str(p).strip() for p in parts if p and str(p).strip()]
    return "\n\n".join(texts) if texts else None


def _strip_tc_token(text: Optional[str]) -> str:
    """Remove a ``[TC-123]``-style token so title fallback can match cleanly."""
    if not text:
        return ""
    cleaned = _TC_TOKEN_RE.sub("", text)
    return re.sub(r"\s+", " ", cleaned).strip().lower()


def _strip_ns(tag: str) -> str:
    """Strip an XML namespace from a tag, e.g. ``{http://x}testcase`` -> ``testcase``."""
    return tag.split("}", 1)[-1]


def apply_results(
    db: Session,
    test_run: models.TestRun,
    parsed: List[ParsedResult],
    fmt: str,
    executor_id: Optional[int],
    auto_create: bool = False,
) -> IngestSummary:
    """Persist matched results to the run and return a summary.

    Matching is constrained to the run's project. ``auto_create=True`` will
    attach test cases not yet in the run; otherwise unmatched-but-in-project
    cases are reported but not written.
    """

    summary = IngestSummary(format=fmt, total=len(parsed))

    # Load the universe of test cases scoped to this project once. The N+1
    # cost would otherwise dominate for large reports.
    case_index = _build_case_index(db, test_run.project_id)

    # Pre-load existing results for this run so we can update in place.
    existing_results = {
        result.test_case_id: result
        for result in db.query(models.TestResult)
        .filter(models.TestResult.test_run_id == test_run.id)
        .order_by(models.TestResult.id)
        .with_for_update()
        .all()
    }
    existing_case_ids = set(existing_results)

    now = datetime.now(timezone.utc)

    # First pass: resolve each parsed record to a case id (if any) and bucket
    # records by case so multiple CI rows hitting the same case (parameterized
    # tests, retries) are aggregated to a single TestResult write.
    resolved: List[Tuple[MatchOutcome, Optional[int]]] = []
    aggregated_by_case: dict[int, ParsedResult] = {}
    aggregate_counts: dict[int, int] = {}
    for record in parsed:
        outcome = MatchOutcome(parsed=record)
        case_id, ambiguity_reason = _resolve_case_id(record, case_index, existing_case_ids)
        if case_id is None:
            outcome.action = "unmatched"
            outcome.reason = ambiguity_reason or "no matching test case in this project"
            resolved.append((outcome, None))
            continue

        test_case = case_index["by_id"].get(case_id)
        if not test_case:
            outcome.action = "unmatched"
            outcome.reason = "matched case is not in this project"
            resolved.append((outcome, None))
            continue

        outcome.test_case_id = case_id
        outcome.test_case_key = canonical_test_case_key(test_case, test_run.project_id)
        outcome.project_seq = test_case.project_seq
        outcome.test_case_title = test_case.title

        # Aggregate: keep the worst-status record per case_id so a single
        # failing parameterization marks the case as failed.
        prior = aggregated_by_case.get(case_id)
        if prior is None or _STATUS_PRIORITY.get(record.status, 0) > _STATUS_PRIORITY.get(prior.status, 0):
            aggregated_by_case[case_id] = record
        aggregate_counts[case_id] = aggregate_counts.get(case_id, 0) + 1
        resolved.append((outcome, case_id))

    # Second pass: write the aggregated record per case (or skip / unmatched).
    written_for_case: dict[int, str] = {}  # case_id -> action ("created"/"updated")
    written_result_ids: dict[int, int] = {}

    for outcome, case_id in resolved:
        if case_id is None:
            summary.results.append(outcome)
            summary.unmatched += 1
            continue

        existing = existing_results.get(case_id)
        if existing is None and not auto_create:
            outcome.action = "skipped"
            outcome.reason = "case is not part of this run (enable auto_create to attach)"
            summary.results.append(outcome)
            summary.skipped += 1
            continue

        # Only the first outcome per case_id actually writes; subsequent
        # records reuse the same id/action with an "aggregated" note so the
        # caller knows multiple rows collapsed. Each input record keeps its
        # own parsed name/status — only the id/action are shared.
        if case_id in written_for_case:
            outcome.action = written_for_case[case_id]
            outcome.test_result_id = written_result_ids.get(case_id)
            outcome.reason = (
                f"aggregated into single result (worst status wins; "
                f"{aggregate_counts.get(case_id, 1)} records for this case)"
            )
            summary.results.append(outcome)
            summary.matched += 1
            continue

        winning = aggregated_by_case[case_id]
        if existing is None:
            db_result = models.TestResult(
                test_run_id=test_run.id,
                test_case_id=case_id,
                executed_by=executor_id,
                status=winning.status,
                actual_result=_build_actual_result(winning),
                comments=_build_comments(winning),
                execution_time=winning.duration_seconds,
                execution_started_at=winning.started_at or now,
                executed_at=now,
                execution_state="completed",
            )
            db.add(db_result)
            db.flush()
            outcome.test_result_id = db_result.id
            outcome.action = "created"
            summary.matched += 1
            summary.created += 1
            existing_results[case_id] = db_result
            written_for_case[case_id] = "created"
            written_result_ids[case_id] = db_result.id
        else:
            existing.status = winning.status
            existing.actual_result = _build_actual_result(winning)
            existing.comments = _build_comments(winning)
            existing.execution_time = winning.duration_seconds
            existing.execution_started_at = winning.started_at or now
            existing.executed_at = now
            existing.execution_state = "completed"
            existing.paused_at = None
            existing.total_paused_time = 0
            existing.manual_time_adjustment = 0
            if executor_id is not None:
                existing.executed_by = executor_id
            # CI ingest clears any pending retest flag — same semantics as a
            # re-run from the UI.
            existing.retest_needed = False
            outcome.test_result_id = existing.id
            outcome.action = "updated"
            summary.matched += 1
            summary.updated += 1
            written_for_case[case_id] = "updated"
            written_result_ids[case_id] = existing.id

        if aggregate_counts.get(case_id, 1) > 1:
            outcome.reason = (
                f"aggregated from {aggregate_counts[case_id]} CI records "
                "(worst status wins)"
            )

        summary.results.append(outcome)

    return summary


def _build_actual_result(record: ParsedResult) -> Optional[str]:
    if record.status == _JUNIT_PASS:
        return None
    parts: List[str] = []
    if record.message:
        parts.append(record.message)
    if record.output:
        parts.append(record.output)
    if not parts:
        return None
    body = "\n\n".join(parts)
    if len(body) > _MAX_ACTUAL_RESULT_CHARS:
        # Keep the head so the most relevant error (usually the assertion
        # message + the top of the traceback) survives; trim the tail.
        body = body[:_MAX_ACTUAL_RESULT_CHARS] + "\n\n…[truncated by CI ingest]"
    return body


def _build_comments(record: ParsedResult) -> str:
    prefix = "Imported from CI"
    if record.raw_status and record.raw_status not in ("passed", "pass"):
        return f"{prefix} ({record.raw_status})"
    return prefix


def _external_key_field_ids(db: Session, project_id: int) -> set:
    """Custom-field definition ids carrying ``external_key`` in this project.

    Same identification rule the CSV import/export dedupe uses (slug, or a
    display name that normalizes to ``external_key``), so the value CI
    matches is the value import/export round-trips.
    """
    definitions = (
        db.query(models.CustomFieldDefinition)
        .filter(models.CustomFieldDefinition.project_id == project_id)
        .all()
    )
    return {
        definition.id
        for definition in definitions
        if normalize_automation_key(definition.slug) == "external_key"
        or normalize_automation_key(definition.name).replace(" ", "_") == "external_key"
    }


def _build_case_index(db: Session, project_id: int, include_deleted: bool = False) -> dict:
    """Pre-index test cases for the project by id, title, and reference.

    When two cases share a title, a reference token, or an automation
    (``external_key`` custom-field) value we record the key as ambiguous
    instead of letting first-write win — the matcher then refuses to pick
    one silently and surfaces the conflict to the caller.

    ``include_deleted`` is for the key resolver, which must distinguish a
    soft-deleted case from a simply missing one; CI matching always excludes
    deleted cases.
    """
    query = (
        db.query(models.TestCase)
        .join(models.TestSuite, models.TestSuite.id == models.TestCase.test_suite_id)
        .filter(models.TestSuite.project_id == project_id)
    )
    if not include_deleted:
        query = query.filter(models.TestCase.is_deleted.is_not(True))  # noqa: E712
    cases = query.options(joinedload(models.TestCase.test_suite)).all()
    by_id: dict[int, models.TestCase] = {}
    by_seq: dict[int, models.TestCase] = {}
    by_title: dict[str, models.TestCase] = {}
    by_reference: dict[str, models.TestCase] = {}
    ambiguous_titles: set[str] = set()
    ambiguous_references: set[str] = set()
    for case in cases:
        by_id[case.id] = case
        if case.project_seq is not None:
            by_seq[case.project_seq] = case
        if case.title:
            key = case.title.strip().lower()
            if key:
                if key in by_title and by_title[key].id != case.id:
                    ambiguous_titles.add(key)
                by_title.setdefault(key, case)
        if case.reference:
            for token in _TOKEN_SPLIT_RE.split(case.reference):
                token = token.strip().lower()
                if not token:
                    continue
                if token in by_reference and by_reference[token].id != case.id:
                    ambiguous_references.add(token)
                by_reference.setdefault(token, case)

    by_external_key: dict[str, models.TestCase] = {}
    ambiguous_external_keys: set[str] = set()
    field_ids = _external_key_field_ids(db, project_id)
    if field_ids and by_id:
        values = (
            db.query(models.CustomFieldValue)
            .filter(
                models.CustomFieldValue.field_definition_id.in_(field_ids),
                models.CustomFieldValue.test_case_id.in_(by_id.keys()),
            )
            .all()
        )
        for value in values:
            key = normalize_automation_key(value.value)
            case = by_id.get(value.test_case_id)
            if not key or case is None:
                continue
            if key in by_external_key and by_external_key[key].id != case.id:
                ambiguous_external_keys.add(key)
            by_external_key.setdefault(key, case)

    return {
        "project_id": project_id,
        "by_id": by_id,
        "by_seq": by_seq,
        "by_title": by_title,
        "by_reference": by_reference,
        "by_external_key": by_external_key,
        "ambiguous_titles": ambiguous_titles,
        "ambiguous_references": ambiguous_references,
        "ambiguous_external_keys": ambiguous_external_keys,
    }


def _resolve_case_id(
    record: ParsedResult,
    case_index: dict,
    existing_case_ids: set,
) -> Tuple[Optional[int], Optional[str]]:
    """Return ``(case_id, reason)``. ``case_id`` is ``None`` on no/ambiguous match."""

    project_id = case_index.get("project_id")

    # 1. Explicit automation key (``external_key`` custom field). Authoritative:
    # an emitter that bothered to send a machine key meant exactly that case,
    # so a miss/ambiguity is reported, never masked by a title guess.
    if record.explicit_automation_key:
        key = normalize_automation_key(record.explicit_automation_key)
        if key in case_index.get("ambiguous_external_keys", set()):
            return None, f"automation key '{record.explicit_automation_key}' matches multiple test cases"
        case = case_index.get("by_external_key", {}).get(key)
        if case is not None:
            return case.id, None
        return None, f"automation key '{record.explicit_automation_key}' not found in this project"

    # 2. Explicit short key (``tc_key`` property): per-project sequence, NOT
    # the global id (that is the legacy ``tc_id`` in step 4). Also authoritative.
    if record.explicit_case_key:
        prefix, seq = parse_tc_token(record.explicit_case_key)
        if seq is None:
            # A digits-only tc_key is read as the sequence on purpose: the
            # property name already says "key", unlike legacy ``tc_id``.
            text = str(record.explicit_case_key).strip()
            if text.isdigit() and int(text) > 0:
                prefix, seq = None, int(text)
            else:
                return None, f"invalid tc_key '{record.explicit_case_key}' (expected TC-007 or P<project>-TC-007)"
        if not tc_prefix_matches(prefix, project_id):
            return None, f"tc_key '{record.explicit_case_key}' is scoped to a different project"
        case = case_index.get("by_seq", {}).get(seq)
        if case is not None:
            return case.id, None
        return None, f"tc_key '{record.explicit_case_key}' not found in this project"

    # 3. Legacy explicit case id from properties / extras (global DB id).
    # Falls through when the id is not in this project, preserving the
    # behavior emitters relied on before tc_key existed.
    if record.explicit_case_id and record.explicit_case_id in case_index["by_id"]:
        return record.explicit_case_id, None

    candidates: List[Tuple[int, int]] = []  # (case_id, score)
    ambiguous_hit: Optional[str] = None

    # Exact automation key used as the whole test name (some emitters put the
    # locator in the name rather than a property).
    full_name_key = normalize_automation_key(record.full_name)
    if full_name_key:
        if full_name_key in case_index.get("ambiguous_external_keys", set()):
            ambiguous_hit = ambiguous_hit or f"automation key '{record.full_name}' matches multiple test cases"
        else:
            automation_case = case_index.get("by_external_key", {}).get(full_name_key)
            if automation_case is not None:
                score = 3 if automation_case.id in existing_case_ids else 1
                candidates.append((automation_case.id, score))

    # 4. [TC-{n}] token in name or classname. In human-written names ``n`` is
    # the per-project ``project_seq`` badge (TC-007), so seq wins; the global
    # id is only a fallback when no case carries that seq (legacy emitters).
    # A token scoped to another project (``P9-TC-7`` in project 2) is an
    # authoritative miss: falling back to the title could attach the result
    # to an unrelated same-titled case here.
    for haystack in (record.name, record.classname or ""):
        token_match = _TC_TOKEN_RE.search(haystack)
        if token_match:
            prefix = token_match.group("prefix")
            prefix = prefix.upper() if prefix else None
            if not tc_prefix_matches(prefix, project_id):
                return None, f"test key '{token_match.group(0)}' is scoped to a different project"
            try:
                candidate = int(token_match.group("seq"))
            except ValueError:
                candidate = None
            if not candidate:
                continue
            seq_case = case_index.get("by_seq", {}).get(candidate)
            if seq_case is not None:
                resolved_id = seq_case.id
                score = 3 if resolved_id in existing_case_ids else 2
                candidates.append((resolved_id, score))
            elif candidate in case_index["by_id"]:
                score = 3 if candidate in existing_case_ids else 2
                candidates.append((candidate, score))

    # 5. Reference field match.
    for haystack in (record.name, record.classname or ""):
        for token in _TOKEN_SPLIT_RE.split(haystack):
            token = token.strip().lower()
            if not token:
                continue
            if token in case_index["ambiguous_references"]:
                ambiguous_hit = ambiguous_hit or f"reference '{token}' matches multiple cases"
                continue
            case = case_index["by_reference"].get(token)
            if case:
                score = 3 if case.id in existing_case_ids else 1
                candidates.append((case.id, score))

    # 6. Title exact match. Fall back to the name with any [TC-id] token
    # stripped, so "login works [TC-999]" still matches case "login works"
    # when the id itself didn't resolve.
    seen_keys: set[str] = set()
    for haystack in (record.name, record.full_name):
        for key in {(haystack or "").strip().lower(), _strip_tc_token(haystack)}:
            if not key or key in seen_keys:
                continue
            seen_keys.add(key)
            if key in case_index["ambiguous_titles"]:
                ambiguous_hit = ambiguous_hit or f"title '{key}' matches multiple cases"
                continue
            case = case_index["by_title"].get(key)
            if case:
                score = 3 if case.id in existing_case_ids else 1
                candidates.append((case.id, score))

    if not candidates:
        return None, ambiguous_hit
    # Highest score wins; ties broken by first occurrence (stable).
    candidates.sort(key=lambda pair: pair[1], reverse=True)
    top_score = candidates[0][1]
    top_ids = {cid for cid, score in candidates if score == top_score}
    if len(top_ids) > 1:
        return None, "multiple test cases matched with equal confidence"
    return candidates[0][0], None


# Malformed short keys: ``TC-``, ``TC-abc``, ``[TC-]`` — shaped like a short
# key but carrying no sequence. Checked only after an exact automation-key
# hit so a stored key that merely resembles one still wins.
_MALFORMED_TC_KEY_RE = re.compile(r"\[?TC[-_]?[^\d\]]*\]?", re.IGNORECASE)


def _resolver_entry(raw_key: str, status: str, *, reason: Optional[str] = None,
                    matched_by: Optional[str] = None, case=None, project_id: Optional[int] = None) -> dict:
    entry = {
        "key": raw_key,
        "status": status,
        "reason": reason,
        "matched_by": matched_by,
        "test_case_id": None,
        "project_seq": None,
        "test_case_key": None,
        "title": None,
        "test_case_status": None,
    }
    if case is not None:
        entry["test_case_id"] = case.id
        entry["project_seq"] = case.project_seq
        entry["test_case_key"] = canonical_test_case_key(case, project_id)
        entry["title"] = case.title
        entry["test_case_status"] = getattr(case, "status", None)
    return entry


def _resolve_one_key(raw_key: str, case_index: dict) -> dict:
    """Resolve a single user-supplied key against the project index.

    Order: exact short key (``TC-007`` / ``P<project>-TC-007``) → automation
    (``external_key`` custom field) → reference token. Soft-deleted cases are
    indexed too and reported as ``deleted`` rather than ``missing`` so a CI
    preflight can tell "never existed" from "exists but was deleted".
    """
    project_id = case_index.get("project_id")
    stripped = str(raw_key or "").strip()
    if not stripped:
        return _resolver_entry(raw_key, "invalid", reason="Key is empty")
    if len(stripped) > 500:
        return _resolver_entry(raw_key, "invalid", reason="Key exceeds 500 characters")

    def _for(case, matched_by: str) -> dict:
        if case is None:
            return _resolver_entry(raw_key, "missing", matched_by=matched_by)
        if getattr(case, "is_deleted", False):
            return _resolver_entry(
                raw_key, "deleted", matched_by=matched_by, case=case, project_id=project_id,
                reason="Test case is deleted",
            )
        return _resolver_entry(raw_key, "resolved", matched_by=matched_by, case=case, project_id=project_id)

    # 1. Exact short key.
    tc_match = _TC_KEY_FULL_RE.fullmatch(stripped)
    if tc_match:
        prefix = tc_match.group("prefix")
        prefix = prefix.upper() if prefix else None
        seq = int(tc_match.group("seq"))
        if seq <= 0:
            return _resolver_entry(raw_key, "invalid", reason="Sequence must be positive")
        if not tc_prefix_matches(prefix, project_id):
            return _resolver_entry(raw_key, "invalid", reason="Key is scoped to a different project")
        case = case_index["by_seq"].get(seq)
        if case is None:
            # Legacy rows have no sequence; the UI falls back to the global
            # id there, so mirror that instead of reporting a false miss.
            legacy = case_index["by_id"].get(seq)
            if legacy is not None and getattr(legacy, "project_seq", None) is None:
                case = legacy
        return _for(case, "tc_key")

    # 2. Automation key (exact, case-insensitive like every other matcher here).
    normalized = normalize_automation_key(stripped)
    if normalized in case_index.get("ambiguous_external_keys", set()):
        return _resolver_entry(raw_key, "ambiguous", matched_by="automation_key",
                                reason="Automation key matches multiple test cases")
    automation_case = case_index.get("by_external_key", {}).get(normalized)
    if automation_case is not None:
        return _for(automation_case, "automation_key")

    # 3. Bare numbers are ambiguous by design (global id vs sequence) — say so
    # instead of guessing, mirroring the tc_id/tc_key trap this feature fixes.
    if stripped.isdigit():
        return _resolver_entry(
            raw_key, "invalid",
            reason="Bare numbers are ambiguous; use the short key (TC-007) or an automation key",
        )
    if _MALFORMED_TC_KEY_RE.fullmatch(stripped):
        return _resolver_entry(raw_key, "invalid", reason="Malformed short key (expected TC-007)")

    # 4. Reference token (single-token keys only; multi-word input can only be
    # an automation key, already handled above). Surrounding brackets are
    # stripped, mirroring the CI tokeniser's ``[AUTH-7]`` / ``(AUTH-7)`` handling.
    if not any(char.isspace() for char in stripped):
        reference_key = normalized.strip("[](){}")
        if reference_key in case_index.get("ambiguous_references", set()):
            return _resolver_entry(raw_key, "ambiguous", matched_by="reference",
                                    reason="Reference matches multiple test cases")
        reference_case = case_index["by_reference"].get(reference_key)
        if reference_case is not None:
            return _for(reference_case, "reference")

    return _resolver_entry(raw_key, "missing", reason="No test case matches this key in this project")


def resolve_test_case_keys(db: Session, project_id: int, raw_keys: List[str]) -> dict:
    """Resolve short/automation/reference keys to test cases in one project.

    Used as a CI preflight: automation frameworks collect their ``[TC-N]``
    tokens (or automation keys) before running, resolve them here, and feed
    ``resolved_test_case_ids`` straight into run creation. Every input gets
    its own result row (input order preserved, duplicates repeated); the id
    lists are de-duplicated in first-seen order for direct API use.
    """
    case_index = _build_case_index(db, project_id, include_deleted=True)
    results = [_resolve_one_key(raw_key, case_index) for raw_key in raw_keys]

    counts = {"resolved": 0, "missing": 0, "ambiguous": 0, "invalid": 0, "deleted": 0, "archived": 0}
    resolved_ids: List[int] = []
    active_ids: List[int] = []
    for entry in results:
        status = entry["status"]
        if status in counts:
            counts[status] += 1
        if status != "resolved":
            continue
        if entry["test_case_id"] not in resolved_ids:
            resolved_ids.append(entry["test_case_id"])
        case_status = str(entry["test_case_status"] or "").strip().lower()
        if case_status == "active":
            if entry["test_case_id"] not in active_ids:
                active_ids.append(entry["test_case_id"])
        elif case_status:
            counts["archived"] += 1

    return {
        "project_id": project_id,
        "total": len(results),
        **counts,
        "resolved_test_case_ids": resolved_ids,
        "active_test_case_ids": active_ids,
        "results": results,
    }

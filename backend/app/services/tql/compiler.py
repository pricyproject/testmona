"""TQL compiler: :class:`~.nodes.Query` AST -> SQLAlchemy clauses.

Walks the AST against a field registry and produces a ``where`` clause plus an
``order_by`` list. Every value is run through its field's coercer and lands in
the query as a bound parameter — never string-interpolated — so a TQL string
cannot inject SQL or reach an unregistered column.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import List, Optional

from sqlalchemy import Enum as SAEnum, String as SAString, and_, false, func, literal, not_, or_
from sqlalchemy.sql.elements import ColumnElement

from . import nodes
from .context import EvalContext
from .errors import TQLError
from .parser import parse
from .registry import FieldSpec

__all__ = ["CompiledTQL", "EvalContext", "compile_tql"]


@dataclass
class CompiledTQL:
    """Result of compiling a TQL string.

    ``where`` is ``None`` when the query had no filter expression (e.g. only an
    ``ORDER BY``, or an empty string). ``order_by`` is a list of ready-to-use
    SQLAlchemy ordering elements (``col.asc()`` / ``col.desc()``); empty when the
    query specified no ordering.
    """
    where: Optional[ColumnElement] = None
    order_by: List[ColumnElement] = field(default_factory=list)


def compile_tql(text: str, registry: dict, context: Optional[EvalContext] = None) -> CompiledTQL:
    """Parse and compile ``text`` against ``registry``.

    Raises :class:`TQLError` for any syntax, field, operator, or value problem.
    """
    ctx = context or EvalContext()
    try:
        query = parse(text)
        where = _compile_node(query.where, registry, ctx) if query.where is not None else None
        order_by = [_compile_order(key, registry) for key in query.order_by]
    except RecursionError as exc:
        # Parser/compiler recursion on deeply nested input (e.g. hundreds of
        # parentheses fits the route length limit) must surface as a user
        # error, not a 500.
        raise TQLError("The query is nested too deeply.") from exc
    return CompiledTQL(where=where, order_by=order_by)


# --- LIKE escaping (mirrors the manual escaping already used in crud) --------

def _like_pattern(value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _negate(column, clause: ColumnElement) -> ColumnElement:
    """Negate a comparison/membership/contains clause while keeping NULL rows.

    SQL three-valued logic makes ``NOT (col LIKE ...)`` evaluate to NULL — and
    thus exclude the row — whenever ``col`` is NULL. But a row whose field is
    unset *should* satisfy "is not X" / "does not contain X" / "is not one of X".
    So an unset column is treated as a match for the negation.
    """
    return or_(column.is_(None), not_(clause))


def _is_textual(column) -> bool:
    """True when the column stores free text (Enum columns don't count, even
    though SQLAlchemy's Enum type subclasses String — on PostgreSQL comparing an
    enum column to ``''`` would not even be valid SQL)."""
    coltype = getattr(column, "type", None)
    return isinstance(coltype, SAString) and not isinstance(coltype, SAEnum)


def _multivalue_member(column, raw: str) -> ColumnElement:
    """Match ``raw`` as a member of a comma-delimited column (e.g. tags).

    ``tags = "security"`` must hit a row stored as ``"security,login"``. We
    lowercase/trim the column, normalize only the whitespace *around* commas
    (``a, b`` vs ``a,b``), wrap it in delimiters, and look for ``,token,`` —
    exact token membership, portable across SQLite/Postgres. Spaces *inside*
    a token are significant: ``"a b"`` and ``"ab"`` are different tags.

    A token containing a comma can never be a single stored tag (commas are
    the delimiter), so it matches nothing rather than spanning two tokens.
    An empty token matches unset columns (NULL or blank), like IS EMPTY.
    """
    token = raw.strip().lower()
    if not token:
        if _is_textual(column):
            return or_(column.is_(None), func.trim(column) == "")
        return column.is_(None)
    if "," in token:
        return false()
    escaped = token.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    normalized = func.trim(func.lower(column))
    for sep in (", ", " ,", ",\t", "\t,"):
        normalized = func.replace(normalized, sep, ",")
    haystack = literal(",").concat(normalized).concat(literal(","))
    return haystack.like(f"%,{escaped},%", escape="\\")


# --- node dispatch ----------------------------------------------------------

def _compile_node(node: nodes.BoolNode, registry: dict, ctx: EvalContext) -> ColumnElement:
    if isinstance(node, nodes.And):
        return and_(*[_compile_node(p, registry, ctx) for p in node.parts])
    if isinstance(node, nodes.Or):
        return or_(*[_compile_node(p, registry, ctx) for p in node.parts])
    if isinstance(node, nodes.Not):
        return _compile_negated(node.node, registry, ctx)
    if isinstance(node, nodes.Comparison):
        return _compile_comparison(node, registry, ctx)
    if isinstance(node, nodes.InList):
        return _compile_in(node, registry, ctx)
    if isinstance(node, nodes.EmptyCheck):
        return _compile_empty(node, registry)
    raise TQLError("Unsupported expression.")


_FLIPPED_OP = {
    "eq": "ne", "ne": "eq",
    "contains": "ncontains", "ncontains": "contains",
    "gt": "lte", "lte": "gt", "lt": "gte", "gte": "lt",
}


def _compile_negated(node: nodes.BoolNode, registry: dict, ctx: EvalContext) -> ColumnElement:
    """Compile ``NOT node`` with the same NULL semantics as the direct negated
    operators (``!=`` / ``NOT IN`` / ``!~`` / ``IS NOT EMPTY``): an unset field
    satisfies a negation. Plain ``not_(clause)`` would evaluate to NULL and
    drop such rows, so negation is pushed to the leaves (De Morgan) where each
    flip already carries the NULL-safe form."""
    if isinstance(node, nodes.And):
        return or_(*[_compile_negated(p, registry, ctx) for p in node.parts])
    if isinstance(node, nodes.Or):
        return and_(*[_compile_negated(p, registry, ctx) for p in node.parts])
    if isinstance(node, nodes.Not):
        return _compile_node(node.node, registry, ctx)
    if isinstance(node, nodes.EmptyCheck):
        return _compile_empty(nodes.EmptyCheck(field=node.field, negate=not node.negate), registry)
    if isinstance(node, nodes.InList):
        return _compile_in(nodes.InList(field=node.field, values=node.values, negate=not node.negate), registry, ctx)
    if isinstance(node, nodes.Comparison):
        flipped = _FLIPPED_OP.get(node.op)
        if flipped is None:
            raise TQLError(f"Operator '{node.op}' is not supported.")
        clause = _compile_comparison(
            nodes.Comparison(field=node.field, op=flipped, value=node.value), registry, ctx)
        if flipped in ("gt", "lt", "gte", "lte"):
            # Ordered flips have no NULL-safe form of their own (unlike the
            # eq/contains flips above, which route through _negate already).
            return _negate(_field(node.field, registry).column, clause)
        return clause
    raise TQLError("Unsupported expression.")


def _field(name: str, registry: dict) -> FieldSpec:
    # Field names are case-insensitive (keywords and function names already
    # are); registry keys are lowercase, so fall back to the lowered name.
    spec = registry.get(name) or registry.get(name.lower())
    if spec is None:
        available = ", ".join(sorted(registry.keys()))
        raise TQLError(f"Unknown field '{name}'. Available fields: {available}.")
    return spec


_OP_DISPLAY = {"eq": "=", "ne": "!=", "gt": ">", "lt": "<", "gte": ">=", "lte": "<=",
               "contains": "~", "ncontains": "!~"}


def _require_op(name: str, op: str, spec: FieldSpec) -> None:
    if op not in spec.ops:
        allowed = ", ".join(_OP_DISPLAY.get(o, o) for o in sorted(spec.ops))
        raise TQLError(f"Operator not supported on field '{name}'. Supported operators: {allowed}.")


def _compile_comparison(node: nodes.Comparison, registry: dict, ctx: EvalContext) -> ColumnElement:
    spec = _field(node.field, registry)
    _require_op(node.field, node.op, spec)
    column = spec.column

    if node.op in ("contains", "ncontains"):
        text = _coerce_text(node.value)
        clause = column.ilike(_like_pattern(text), escape="\\")
        return _negate(column, clause) if node.op == "ncontains" else clause

    # Case-insensitive fields (system keys like DEF-1): exact match via ILIKE
    # with the value escaped so %/_ stay literal.
    if spec.case_insensitive and node.op in ("eq", "ne"):
        text = _coerce_text(node.value)
        escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        clause = column.ilike(escaped, escape="\\")
        return _negate(column, clause) if node.op == "ne" else clause

    # On a comma-delimited field, eq/ne mean "is (not) one of the tags".
    if spec.multivalue and node.op in ("eq", "ne"):
        clause = _multivalue_member(column, _coerce_text(node.value))
        return _negate(column, clause) if node.op == "ne" else clause

    value = spec.coerce(node.value, ctx)
    if node.op == "eq":
        return column == value
    if node.op == "ne":
        # NULL-safe, matching NOT IN / !~: an unset field "is not X".
        return _negate(column, column == value)
    if node.op == "gt":
        return column > value
    if node.op == "lt":
        return column < value
    if node.op == "gte":
        return column >= value
    if node.op == "lte":
        return column <= value
    raise TQLError(f"Operator '{node.op}' is not supported.")


def _compile_in(node: nodes.InList, registry: dict, ctx: EvalContext) -> ColumnElement:
    spec = _field(node.field, registry)
    # IN is an equality family operator; allow it wherever eq is allowed.
    if "eq" not in spec.ops:
        raise TQLError(f"IN is not supported on field '{node.field}'.")
    if not node.values:
        raise TQLError("IN requires at least one value.")
    # On a comma-delimited field, IN means "shares any of these tags".
    if spec.multivalue:
        clause = or_(*[_multivalue_member(spec.column, _coerce_text(v)) for v in node.values])
    elif spec.case_insensitive:
        clause = or_(*[
            spec.column.ilike(
                _coerce_text(v).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_"),
                escape="\\")
            for v in node.values
        ])
    else:
        clause = spec.column.in_([spec.coerce(v, ctx) for v in node.values])
    return _negate(spec.column, clause) if node.negate else clause


def _compile_empty(node: nodes.EmptyCheck, registry: dict) -> ColumnElement:
    spec = _field(node.field, registry)
    column = spec.column
    # Text columns hold unset values as '' (or whitespace) as often as NULL —
    # forms submit empty inputs as "" — so EMPTY must cover both spellings.
    if _is_textual(column):
        if node.negate:
            return and_(column.isnot(None), func.trim(column) != "")
        return or_(column.is_(None), func.trim(column) == "")
    return column.isnot(None) if node.negate else column.is_(None)


def _compile_order(key: nodes.OrderKey, registry: dict) -> ColumnElement:
    spec = _field(key.field, registry)
    if not spec.sortable:
        raise TQLError(f"Field '{key.field}' is not sortable.")
    return spec.column.desc() if key.descending else spec.column.asc()


def _coerce_text(value: nodes.Value) -> str:
    if isinstance(value, nodes.StringVal):
        return value.value
    if isinstance(value, nodes.BarewordVal):
        return value.value
    if isinstance(value, nodes.NumberVal):
        # float() guards against a directly-built AST passing an int.
        if not math.isfinite(float(value.value)):
            raise TQLError("Expected a text value here.")
        return str(int(value.value)) if float(value.value).is_integer() else str(value.value)
    raise TQLError("Expected a text value here.")

"""CRUD helpers for the Doc Hub (spaces, folders, docs, versions).

Kept separate from the large ``crud.py`` module. Docs store canonical Markdown;
each save snapshots a :class:`DocVersion` (mirrors the requirement version flow).
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from typing import Any, List, Optional

from sqlalchemy import desc, distinct, exists, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import models, schemas
from .crud import safe_commit
from .features import is_feature_enabled
from .services import watch_service


# --------------------------------------------------------------------------- #
# Slugs                                                                        #
# --------------------------------------------------------------------------- #

def slugify(value: str) -> str:
    """Produce a URL-friendly slug. Falls back to ``item`` for empty input."""
    text = (value or "").strip().lower()
    text = re.sub(r"[^\w\s-]", "", text, flags=re.UNICODE)
    text = re.sub(r"[\s_-]+", "-", text).strip("-")
    return text or "item"


def _unique_space_slug(db: Session, project_id: Optional[int], base: str, exclude_id: Optional[int] = None) -> str:
    slug = base
    n = 2
    while True:
        q = (
            db.query(models.DocSpace)
            .filter(models.DocSpace.project_id.is_(project_id) if project_id is None
                    else models.DocSpace.project_id == project_id)
            .filter(models.DocSpace.slug == slug)
        )
        if exclude_id is not None:
            q = q.filter(models.DocSpace.id != exclude_id)
        if q.first() is None:
            return slug
        slug = f"{base}-{n}"
        n += 1


def _unique_doc_slug(db: Session, space_id: int, base: str, exclude_id: Optional[int] = None) -> str:
    slug = base
    n = 2
    while True:
        q = db.query(models.Doc).filter(
            models.Doc.space_id == space_id, models.Doc.slug == slug
        )
        if exclude_id is not None:
            q = q.filter(models.Doc.id != exclude_id)
        if q.first() is None:
            return slug
        slug = f"{base}-{n}"
        n += 1


# --------------------------------------------------------------------------- #
# Spaces                                                                       #
# --------------------------------------------------------------------------- #

def get_space(db: Session, space_id: int) -> Optional[models.DocSpace]:
    return db.query(models.DocSpace).filter(models.DocSpace.id == space_id).first()


def list_spaces(
    db: Session,
    project_id: Optional[int] = None,
    include_global: bool = True,
) -> List[models.DocSpace]:
    """List spaces. When ``project_id`` is given, returns that project's spaces
    (plus global spaces when ``include_global``). When ``project_id`` is None,
    returns only global spaces."""
    q = db.query(models.DocSpace)
    if project_id is None:
        q = q.filter(models.DocSpace.project_id.is_(None))
    elif include_global:
        q = q.filter(
            or_(models.DocSpace.project_id == project_id, models.DocSpace.project_id.is_(None))
        )
    else:
        q = q.filter(models.DocSpace.project_id == project_id)
    return q.order_by(models.DocSpace.order_index, models.DocSpace.name).all()


def space_stats(db: Session) -> dict:
    """Per-space rollups for the hub sidebar/header: total + per-status doc
    counts, folder count, and the most recent doc activity timestamp."""
    stats: dict[int, dict[str, Any]] = {}

    def entry(space_id: int) -> dict[str, Any]:
        return stats.setdefault(space_id, {
            "doc_count": 0,
            "draft_count": 0,
            "published_count": 0,
            "archived_count": 0,
            "folder_count": 0,
            "last_doc_updated_at": None,
        })

    doc_rows = (
        db.query(
            models.Doc.space_id,
            models.Doc.status,
            func.count(models.Doc.id),
            func.max(func.coalesce(models.Doc.updated_at, models.Doc.created_at)),
        )
        .group_by(models.Doc.space_id, models.Doc.status)
        .all()
    )
    for space_id, status, count, last_at in doc_rows:
        e = entry(space_id)
        e["doc_count"] += count
        status_value = status.value if hasattr(status, "value") else str(status)
        key = f"{status_value}_count"
        if key in e:
            e[key] += count
        if last_at is not None and (e["last_doc_updated_at"] is None or last_at > e["last_doc_updated_at"]):
            e["last_doc_updated_at"] = last_at

    folder_rows = (
        db.query(models.DocFolder.space_id, func.count(models.DocFolder.id))
        .group_by(models.DocFolder.space_id)
        .all()
    )
    for space_id, count in folder_rows:
        entry(space_id)["folder_count"] = count

    return stats


def create_space(db: Session, payload: schemas.DocSpaceCreate, actor_id: int) -> models.DocSpace:
    space = models.DocSpace(
        uuid=str(uuid.uuid4()),
        name=payload.name,
        slug=_unique_space_slug(db, payload.project_id, slugify(payload.name)),
        description=payload.description,
        project_id=payload.project_id,
        classification=payload.classification,
        icon=payload.icon,
        color=payload.color,
        created_by=actor_id,
    )
    db.add(space)
    safe_commit(db)
    db.refresh(space)
    return space


def update_space(db: Session, space: models.DocSpace, payload: schemas.DocSpaceUpdate) -> models.DocSpace:
    data = payload.model_dump(exclude_unset=True)
    new_name = data.get("name")
    if new_name and new_name != space.name:
        space.slug = _unique_space_slug(db, space.project_id, slugify(new_name), exclude_id=space.id)
    for field, value in data.items():
        setattr(space, field, value)
    safe_commit(db)
    db.refresh(space)
    return space


def reorder_spaces(db: Session, spaces: List[models.DocSpace]) -> None:
    """Persist the given display order (position becomes ``order_index``)."""
    for index, space in enumerate(spaces):
        if (space.order_index or 0) != index:
            space.order_index = index
    safe_commit(db)


def delete_space(db: Session, space: models.DocSpace) -> None:
    db.delete(space)
    safe_commit(db)


# --------------------------------------------------------------------------- #
# Folders                                                                      #
# --------------------------------------------------------------------------- #

def get_folder(db: Session, folder_id: int) -> Optional[models.DocFolder]:
    return db.query(models.DocFolder).filter(models.DocFolder.id == folder_id).first()


def list_folders(db: Session, space_id: int) -> List[models.DocFolder]:
    return (
        db.query(models.DocFolder)
        .filter(models.DocFolder.space_id == space_id)
        .order_by(models.DocFolder.order_index, models.DocFolder.name)
        .all()
    )


def create_folder(db: Session, payload: schemas.DocFolderCreate, commit: bool = True) -> models.DocFolder:
    folder = models.DocFolder(
        uuid=str(uuid.uuid4()),
        name=payload.name,
        space_id=payload.space_id,
        parent_folder_id=payload.parent_folder_id,
    )
    db.add(folder)
    if commit:
        safe_commit(db)
        db.refresh(folder)
    else:
        db.flush()
    return folder


def update_folder(db: Session, folder: models.DocFolder, payload: schemas.DocFolderUpdate) -> models.DocFolder:
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(folder, field, value)
    safe_commit(db)
    db.refresh(folder)
    return folder


def delete_folder(db: Session, folder: models.DocFolder) -> None:
    replacement_parent_id = folder.parent_folder_id
    (
        db.query(models.Doc)
        .filter(models.Doc.folder_id == folder.id)
        .update({models.Doc.folder_id: replacement_parent_id}, synchronize_session=False)
    )
    (
        db.query(models.DocFolder)
        .filter(models.DocFolder.parent_folder_id == folder.id)
        .update({models.DocFolder.parent_folder_id: replacement_parent_id}, synchronize_session=False)
    )
    db.delete(folder)
    safe_commit(db)


# --------------------------------------------------------------------------- #
# Versions                                                                     #
# --------------------------------------------------------------------------- #

# Snapshotted fields compared between revisions to detect real changes. The
# names match the ``changed_fields`` vocabulary watchers receive.
_SNAPSHOT_FIELDS = ("title", "content", "status", "classification", "tags")


def doc_revisions_enabled(db: Session, doc: models.Doc) -> bool:
    """Whether revision history is enabled for ``doc``.

    Project-scoped docs honor the per-project ``doc_revisions`` feature toggle a
    project admin controls; global docs (no project) always keep history."""
    if doc.project_id is None:
        return True
    project = (
        db.query(models.Project)
        .filter(models.Project.id == doc.project_id)
        .first()
    )
    return is_feature_enabled(project, "doc_revisions")


def _latest_version(db: Session, doc: models.Doc) -> Optional[models.DocVersion]:
    return (
        db.query(models.DocVersion)
        .filter(models.DocVersion.doc_id == doc.id)
        .order_by(models.DocVersion.version_number.desc())
        .first()
    )


def _changed_fields(latest: Optional[models.DocVersion], doc: models.Doc, status_value) -> List[str]:
    """Snapshotted fields that differ between ``latest`` and the doc's current
    state. With no prior version, everything counts as changed."""
    if latest is None:
        return list(_SNAPSHOT_FIELDS)
    changed: List[str] = []
    if latest.title != doc.title:
        changed.append("title")
    if latest.content_markdown != doc.content_markdown:
        changed.append("content")
    if latest.status != status_value:
        changed.append("status")
    if latest.classification != doc.classification:
        changed.append("classification")
    if latest.tags != doc.tags:
        changed.append("tags")
    return changed


def record_doc_version(
    db: Session,
    doc: models.Doc,
    action: str = "updated",
    actor_id: Optional[int] = None,
    change_note: Optional[str] = None,
    name: Optional[str] = None,
    force: bool = False,
    commit: bool = True,
    batch=None,
) -> Optional[models.DocVersion]:
    """Snapshot the doc's current content as a new dense, 1-based version row.

    Returns ``None`` (recording nothing) when revision history is disabled for
    the doc's project, so callers in the normal save path stay oblivious to the
    toggle. Routine ``updated`` saves are skipped when nothing snapshotted
    changed; ``created``/``restored``/``published`` and ``force`` (manual named
    revisions) always record.
    """
    if not doc_revisions_enabled(db, doc):
        return None

    latest = _latest_version(db, doc)
    status_value = getattr(doc.status, "value", doc.status)
    # Which snapshotted fields changed vs the previous version — used both to
    # short-circuit no-op saves and to tell watchers what actually changed.
    changed_fields = _changed_fields(latest, doc, status_value) if latest is not None else []
    if action == "updated" and not force and latest is not None and not changed_fields:
        return latest

    last_number = latest.version_number if latest is not None else 0
    version = models.DocVersion(
        doc_id=doc.id,
        version_number=last_number + 1,
        action=action,
        name=name,
        title=doc.title,
        content_markdown=doc.content_markdown,
        status=status_value,
        classification=doc.classification,
        tags=doc.tags,
        change_note=change_note,
        created_by=actor_id,
    )
    db.add(version)
    doc.current_version = version.version_number

    # Alert watchers about real content changes — never about the doc's own
    # creation nor the first-ever snapshot (nobody can be watching yet, and
    # there is no prior version to diff against). Queued on the session so it
    # commits atomically with the version, whether we commit here or the caller
    # does (e.g. restore passes commit=False).
    if action != "created" and latest is not None:
        watch_service.notify_watchers_of_change(
            db,
            entity_type=watch_service.DOC,
            entity_id=doc.id,
            label=f'"{doc.title}"',
            version_number=version.version_number,
            action=action,
            actor_id=actor_id,
            changed_fields=changed_fields,
            change_note=change_note,
            batch=batch,
        )

    if commit:
        try:
            safe_commit(db)
        except IntegrityError:
            # `version_number` is computed in Python against a unique index, so two
            # concurrent saves of the same doc (e.g. the editor autosaving while a
            # collaborator saves) collide. Re-derive the number from the database and
            # retry once rather than surfacing a 500 and losing the writer's content.
            db.rollback()
            latest = _latest_version(db, doc)
            version.version_number = (latest.version_number if latest is not None else 0) + 1
            doc.current_version = version.version_number
            db.add(version)
            safe_commit(db)
        db.refresh(version)
        db.refresh(doc)
    return version


def create_named_revision(
    db: Session,
    doc: models.Doc,
    actor_id: Optional[int] = None,
    name: Optional[str] = None,
    change_note: Optional[str] = None,
) -> models.DocVersion:
    """Pin the doc's current content as an explicit milestone revision.

    Unlike an autosave snapshot this always records (``force``) — even when the
    content is byte-identical to the latest version — so an author can mark a
    point in time (e.g. "Approved draft") regardless of edit activity."""
    return record_doc_version(
        db,
        doc,
        action="snapshot",
        actor_id=actor_id,
        name=name,
        change_note=change_note,
        force=True,
        commit=True,
    )


def clear_doc_versions(db: Session, doc: models.Doc, actor_id: Optional[int] = None) -> Optional[models.DocVersion]:
    """Delete a doc's entire revision history and re-seed a single baseline
    snapshot of the current content, so restore/compare stay coherent."""
    db.query(models.DocVersion).filter(models.DocVersion.doc_id == doc.id).delete(synchronize_session=False)
    doc.current_version = 0
    baseline = record_doc_version(
        db, doc, action="created", actor_id=actor_id,
        change_note="History cleared", commit=False,
    )
    safe_commit(db)
    db.refresh(doc)
    if baseline is not None:
        db.refresh(baseline)
    return baseline


def restore_doc_version(
    db: Session,
    doc: models.Doc,
    version: models.DocVersion,
    actor_id: Optional[int] = None,
    change_note: Optional[str] = None,
) -> models.Doc:
    doc.title = version.title
    doc.content_markdown = version.content_markdown or ""
    if version.status:
        doc.status = models.DocStatus(version.status)
    doc.classification = version.classification
    doc.tags = version.tags
    doc.updated_by = actor_id
    record_doc_version(
        db,
        doc,
        action="restored",
        actor_id=actor_id,
        change_note=change_note or f"Restored from v{version.version_number}",
        commit=False,
    )
    safe_commit(db)
    db.refresh(doc)
    return doc


# --------------------------------------------------------------------------- #
# Docs                                                                         #
# --------------------------------------------------------------------------- #

def get_doc(db: Session, doc_id: int) -> Optional[models.Doc]:
    return db.query(models.Doc).filter(models.Doc.id == doc_id).first()


# Columns returned for list rows — everything DocListItem needs EXCEPT the full
# body, which is replaced by a short server-side substring so large documents
# don't bloat list responses.
_LIST_EXCERPT_CHARS = 400


def _list_columns():
    D = models.Doc
    return [
        D.id, D.project_seq, D.uuid, D.title, D.slug, D.space_id, D.folder_id, D.project_id,
        D.classification, D.status, D.tags, D.dir, D.language, D.current_version,
        D.share_scope, D.view_count, D.last_viewed_at, D.created_by, D.updated_by,
        D.created_at, D.updated_at,
        func.substr(func.coalesce(D.content_markdown, ""), 1, _LIST_EXCERPT_CHARS).label("content_markdown"),
    ]


def _doc_filter_conditions(
    space_id, project_id, folder_id, classification, status, tag, q, include_global, global_only,
    exclude_requirement_id: Optional[int] = None,
    linked_requirement_id: Optional[int] = None,
):
    """Build the WHERE conditions shared by the list and count queries."""
    D = models.Doc
    conds = []
    if space_id is not None:
        conds.append(D.space_id == space_id)
    if global_only:
        conds.append(D.project_id.is_(None))
    elif project_id is not None:
        if include_global:
            conds.append(or_(D.project_id == project_id, D.project_id.is_(None)))
        else:
            conds.append(D.project_id == project_id)
    if folder_id is not None:
        conds.append(D.folder_id == folder_id)
    if classification:
        conds.append(D.classification == classification.strip())
    if status:
        conds.append(D.status == models.DocStatus(status.strip().lower()))
    if tag:
        tag_value = tag.strip().replace(' ', '').replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        normalized_tags = func.replace(D.tags, " ", "")
        conds.append(
            or_(
                normalized_tags.ilike(tag_value, escape='\\'),
                normalized_tags.ilike(f"{tag_value},%", escape='\\'),
                normalized_tags.ilike(f"%,{tag_value},%", escape='\\'),
                normalized_tags.ilike(f"%,{tag_value}", escape='\\'),
            )
        )
    if q:
        escaped_q = q.strip().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        like = f"%{escaped_q}%"
        conds.append(or_(D.title.ilike(like, escape='\\'), D.content_markdown.ilike(like, escape='\\')))
    requirement_id = linked_requirement_id or exclude_requirement_id
    if requirement_id is not None:
        link = models.DocRequirementLink
        linked = exists().where(link.doc_id == D.id, link.requirement_id == requirement_id)
        conds.append(linked if linked_requirement_id is not None else ~linked)
        if project_id is not None:
            conds.append(D.project_id == project_id)
    return conds


def list_docs(
    db: Session,
    space_id: Optional[int] = None,
    project_id: Optional[int] = None,
    folder_id: Optional[int] = None,
    classification: Optional[str] = None,
    status: Optional[str] = None,
    tag: Optional[str] = None,
    q: Optional[str] = None,
    include_global: bool = False,
    global_only: bool = False,
    pinned_only: bool = False,
    visited_only: bool = False,
    sort: str = "latest_edited",
    user_id: Optional[int] = None,
    skip: int = 0,
    limit: int = 200,
    exclude_requirement_id: Optional[int] = None,
    linked_requirement_id: Optional[int] = None,
):
    """Return lightweight list rows (full body replaced by a short excerpt)."""
    D = models.Doc
    conds = _doc_filter_conditions(
        space_id, project_id, folder_id, classification, status, tag, q, include_global, global_only,
        exclude_requirement_id, linked_requirement_id,
    )
    query = db.query(*_list_columns()).filter(*conds)
    if user_id is not None and (sort == "latest_visited" or visited_only):
        query = query.outerjoin(
            models.DocVisit,
            (models.DocVisit.doc_id == D.id) & (models.DocVisit.user_id == user_id),
        )
        if visited_only:
            query = query.filter(models.DocVisit.id.isnot(None))
    if user_id is not None and pinned_only:
        query = query.join(
            models.DocPin,
            (models.DocPin.doc_id == D.id) & (models.DocPin.user_id == user_id),
        )
    if sort == "latest_visited" and user_id is not None:
        query = query.order_by(desc(models.DocVisit.last_visited_at).nullslast(), D.updated_at.desc().nullslast(), D.id.desc())
    elif sort == "title":
        query = query.order_by(D.title.asc(), D.id.desc())
    elif sort == "created":
        query = query.order_by(D.created_at.desc().nullslast(), D.id.desc())
    else:
        query = query.order_by(D.updated_at.desc().nullslast(), D.id.desc())
    return query.offset(skip).limit(limit).all()


def count_docs(
    db: Session,
    space_id: Optional[int] = None,
    project_id: Optional[int] = None,
    folder_id: Optional[int] = None,
    classification: Optional[str] = None,
    status: Optional[str] = None,
    tag: Optional[str] = None,
    q: Optional[str] = None,
    include_global: bool = False,
    global_only: bool = False,
    pinned_only: bool = False,
    visited_only: bool = False,
    user_id: Optional[int] = None,
    exclude_requirement_id: Optional[int] = None,
    linked_requirement_id: Optional[int] = None,
) -> int:
    conds = _doc_filter_conditions(
        space_id, project_id, folder_id, classification, status, tag, q, include_global, global_only,
        exclude_requirement_id, linked_requirement_id,
    )
    query = db.query(func.count(models.Doc.id)).filter(*conds)
    if user_id is not None and pinned_only:
        query = query.join(
            models.DocPin,
            (models.DocPin.doc_id == models.Doc.id) & (models.DocPin.user_id == user_id),
        )
    if user_id is not None and visited_only:
        query = query.join(
            models.DocVisit,
            (models.DocVisit.doc_id == models.Doc.id) & (models.DocVisit.user_id == user_id),
        )
    return query.scalar() or 0


def set_doc_pin(db: Session, doc_id: int, user_id: int, pinned: bool) -> bool:
    pin = (
        db.query(models.DocPin)
        .filter(models.DocPin.doc_id == doc_id, models.DocPin.user_id == user_id)
        .first()
    )
    if pinned and pin is None:
        db.add(models.DocPin(doc_id=doc_id, user_id=user_id))
    elif not pinned and pin is not None:
        db.delete(pin)
    safe_commit(db)
    return pinned


def _doc_tag_set(value: Optional[str]) -> set:
    return {t.strip().lower() for t in (value or "").split(",") if t.strip()}


_DOC_TOPIC_STOPWORDS: set[str] = {
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "for", "from",
    "how", "in", "into", "is", "it", "of", "on", "or", "that", "the", "this",
    "to", "with", "when", "where", "will",
}


def _doc_topic_tokens(value: Optional[str]) -> set[str]:
    from .services.similarity_service import normalize_text, _tokens

    return {
        token for token in _tokens(normalize_text(value or ""))
        if len(token) > 2 and token not in _DOC_TOPIC_STOPWORDS
    }


def _doc_topic_score(source_tokens: set[str], candidate_tokens: set[str]) -> float:
    if not source_tokens or not candidate_tokens:
        return 0.0
    overlap = source_tokens & candidate_tokens
    if not overlap:
        return 0.0
    coverage = len(overlap) / min(len(source_tokens), len(candidate_tokens))
    jaccard = len(overlap) / len(source_tokens | candidate_tokens)
    return max(jaccard, coverage * 0.72)


def suggest_docs(
    db: Session,
    doc: models.Doc,
    exclude_ids: Optional[List[int]] = None,
    limit: int = 6,
    candidate_cap: int = 400,
) -> List[tuple]:
    """Rank docs similar to ``doc`` by blending tag overlap, title similarity and
    body similarity (reuses the test-case similarity helpers). Candidates are the
    doc's project + global docs (all readable by anyone who can read the source),
    capped for scalability. Returns ``[(score, row, matched_tags), …]``."""
    from .services.similarity_service import normalize_text, _tokens, _jaccard

    src_title = _tokens(normalize_text(doc.title))
    src_tags = _doc_tag_set(doc.tags)
    src_content = _tokens(normalize_text((doc.content_markdown or "")[:4000]))

    D = models.Doc
    scope = (
        or_(D.project_id == doc.project_id, D.project_id.is_(None))
        if doc.project_id is not None
        else D.project_id.is_(None)
    )
    rows = (
        db.query(
            D.id, D.uuid, D.title, D.slug, D.space_id, D.project_id,
            D.classification, D.status, D.tags, D.current_version,
            func.substr(func.coalesce(D.content_markdown, ""), 1, 2000).label("content"),
        )
        .filter(scope, D.id != doc.id)
        .filter(D.status != models.DocStatus.ARCHIVED)
        .limit(candidate_cap)
        .all()
    )

    excluded = set(exclude_ids or [])
    src_tags_fs = frozenset(src_tags)
    scored: List[tuple] = []
    for r in rows:
        if r.id in excluded:
            continue
        cand_tags = _doc_tag_set(r.tags)
        tag_score = _jaccard(src_tags_fs, frozenset(cand_tags)) if (src_tags or cand_tags) else 0.0
        title_score = _jaccard(src_title, _tokens(normalize_text(r.title)))
        content_score = _jaccard(src_content, _tokens(normalize_text(r.content or "")))
        score = 0.45 * tag_score + 0.30 * title_score + 0.25 * content_score
        if score <= 0.0:
            continue
        matched_tags = sorted(src_tags & cand_tags)
        scored.append((score, r, matched_tags))

    scored.sort(key=lambda item: item[0], reverse=True)
    return scored[:limit]


def find_duplicate_docs(
    db: Session,
    doc: models.Doc,
    limit: int = 5,
    min_score: float = 0.42,
) -> List[tuple]:
    """Find likely duplicate docs covering the same topic under different
    titles. Uses the same cheap similarity inputs as related suggestions, but
    applies a stricter threshold and hides already-related docs."""
    from .services.similarity_service import normalize_text, _jaccard

    if doc.status == models.DocStatus.ARCHIVED:
        return []
    related_ids = {
        row.related_doc_id
        for row in db.query(models.DocRelatedLink.related_doc_id)
        .filter(models.DocRelatedLink.doc_id == doc.id)
        .all()
    }
    related_ids.update(
        row.doc_id
        for row in db.query(models.DocRelatedLink.doc_id)
        .filter(models.DocRelatedLink.related_doc_id == doc.id)
        .all()
    )
    normalized_title = normalize_text(doc.title)
    source_title_tokens = _doc_topic_tokens(doc.title)
    source_body_tokens = _doc_topic_tokens((doc.content_markdown or "")[:6000])
    source_topic_tokens = source_title_tokens | source_body_tokens | _doc_tag_set(doc.tags)
    candidates = suggest_docs(db, doc, exclude_ids=list(related_ids), limit=250)
    result: List[tuple] = []
    for score, row, matched_tags in candidates:
        if normalize_text(row.title) == normalized_title:
            continue
        candidate_title_tokens = _doc_topic_tokens(row.title)
        candidate_body_tokens = _doc_topic_tokens(row.content or "")
        topic_score = _doc_topic_score(
            source_topic_tokens,
            candidate_title_tokens | candidate_body_tokens | _doc_tag_set(row.tags),
        )
        body_score = _jaccard(source_body_tokens, candidate_body_tokens) if (source_body_tokens or candidate_body_tokens) else 0.0
        title_score = _jaccard(source_title_tokens, candidate_title_tokens) if (source_title_tokens or candidate_title_tokens) else 0.0
        final_score = max(score, (0.58 * topic_score) + (0.28 * body_score) + (0.14 * title_score))
        if final_score < min_score:
            continue
        reasons = []
        if matched_tags:
            reasons.append("shared_tags")
        if topic_score >= 0.5 or body_score >= 0.45:
            reasons.append("same_topic")
        if title_score < 0.2:
            reasons.append("different_title")
        if final_score >= 0.65:
            reasons.append("high_similarity")
        elif final_score >= 0.5:
            reasons.append("similar_topic")
        else:
            reasons.append("possible_overlap")
        result.append((final_score, row, matched_tags, reasons))
        if len(result) >= limit:
            break
    return result


def _split_tags(value: Optional[str]) -> List[str]:
    seen = set()
    tags = []
    for tag in (value or "").split(","):
        cleaned = tag.strip()
        key = cleaned.lower()
        if cleaned and key not in seen:
            seen.add(key)
            tags.append(cleaned)
    return tags


def _merge_tags(a: Optional[str], b: Optional[str]) -> Optional[str]:
    tags = _split_tags(a)
    seen = {tag.lower() for tag in tags}
    for tag in _split_tags(b):
        if tag.lower() not in seen:
            seen.add(tag.lower())
            tags.append(tag)
    return ", ".join(tags) if tags else None


def _append_merged_content(target: models.Doc, source: models.Doc, note: Optional[str]) -> str:
    parts = [(target.content_markdown or "").rstrip()]
    source_body = (source.content_markdown or "").strip()
    safe_source_title = (source.title or f"Document #{source.id}").strip()
    if source_body:
        heading = f"## Merged from {safe_source_title}"
        block = f"{heading}\n\n{source_body}"
        if note:
            block = f"{heading}\n\n> Merge note: {note.strip()}\n\n{source_body}"
        parts.append(block)
    elif note:
        parts.append(f"## Merged from {safe_source_title}\n\n> Merge note: {note.strip()}")
    return "\n\n".join(part for part in parts if part).strip()


def _archive_source_content(source: models.Doc, target: models.Doc, note: Optional[str]) -> str:
    lines = [
        f"> This document was merged into [{target.title}](../{target.id}).",
    ]
    if note:
        lines.append(f"> Merge note: {note.strip()}")
    previous = (source.content_markdown or "").strip()
    if previous:
        lines.extend(["", "## Previous content", "", previous])
    return "\n".join(lines).strip()


def _transfer_unique_link(
    db: Session,
    model: Any,
    source_doc_id: int,
    target_doc_id: int,
    source_field: str,
    target_field: str,
) -> dict[str, int]:
    moved = 0
    skipped = 0
    rows = db.query(model).filter(getattr(model, source_field) == source_doc_id).all()
    for row in rows:
        other_id = getattr(row, target_field)
        if other_id == target_doc_id:
            db.delete(row)
            skipped += 1
            continue
        exists = (
            db.query(model.id)
            .filter(getattr(model, source_field) == target_doc_id, getattr(model, target_field) == other_id)
            .first()
        )
        if exists:
            db.delete(row)
            skipped += 1
            continue
        setattr(row, source_field, target_doc_id)
        moved += 1
    return {"moved": moved, "skipped": skipped}


def _preserved_reference_count(transferred: dict[str, int]) -> int:
    return sum(value for key, value in transferred.items() if key != "skipped_duplicates")


def merge_duplicate_doc(
    db: Session,
    target: models.Doc,
    source: models.Doc,
    actor_id: int,
    note: Optional[str] = None,
) -> dict:
    """Merge ``source`` into ``target`` and archive the source while preserving
    references as much as possible. Caller owns permission checks."""
    if target.id == source.id:
        raise ValueError("Cannot merge a document into itself")
    if target.status == models.DocStatus.ARCHIVED:
        raise ValueError("Cannot merge into an archived document")
    if source.status == models.DocStatus.ARCHIVED:
        raise ValueError("Cannot merge an already archived document")

    transferred = {
        "requirement_links": 0,
        "related_links": 0,
        "pins": 0,
        "visits": 0,
        "feedback": 0,
        "skipped_duplicates": 0,
    }

    target.content_markdown = _append_merged_content(target, source, note)
    target.tags = _merge_tags(target.tags, source.tags)
    if not target.classification and source.classification:
        target.classification = source.classification
    target.updated_by = actor_id

    for link in db.query(models.DocRequirementLink).filter(models.DocRequirementLink.doc_id == source.id).all():
        exists = (
            db.query(models.DocRequirementLink.id)
            .filter(
                models.DocRequirementLink.doc_id == target.id,
                models.DocRequirementLink.requirement_id == link.requirement_id,
            )
            .first()
        )
        if exists:
            db.delete(link)
            transferred["skipped_duplicates"] += 1
            continue
        link.doc_id = target.id
        transferred["requirement_links"] += 1

    related_outgoing = _transfer_unique_link(
        db, models.DocRelatedLink, source.id, target.id, "doc_id", "related_doc_id",
    )
    related_incoming = _transfer_unique_link(
        db, models.DocRelatedLink, source.id, target.id, "related_doc_id", "doc_id",
    )
    transferred["related_links"] += related_outgoing["moved"] + related_incoming["moved"]
    transferred["skipped_duplicates"] += related_outgoing["skipped"] + related_incoming["skipped"]

    for pin in db.query(models.DocPin).filter(models.DocPin.doc_id == source.id).all():
        existing = (
            db.query(models.DocPin)
            .filter(models.DocPin.doc_id == target.id, models.DocPin.user_id == pin.user_id)
            .first()
        )
        if existing:
            db.delete(pin)
            transferred["skipped_duplicates"] += 1
            continue
        pin.doc_id = target.id
        transferred["pins"] += 1

    for visit in db.query(models.DocVisit).filter(models.DocVisit.doc_id == source.id).all():
        existing = (
            db.query(models.DocVisit)
            .filter(models.DocVisit.doc_id == target.id, models.DocVisit.user_id == visit.user_id)
            .first()
        )
        if existing:
            existing.visit_count = (existing.visit_count or 0) + (visit.visit_count or 0)
            if visit.first_visited_at and (not existing.first_visited_at or visit.first_visited_at < existing.first_visited_at):
                existing.first_visited_at = visit.first_visited_at
            if visit.last_visited_at and (not existing.last_visited_at or visit.last_visited_at > existing.last_visited_at):
                existing.last_visited_at = visit.last_visited_at
            db.delete(visit)
            transferred["visits"] += 1
            continue
        visit.doc_id = target.id
        transferred["visits"] += 1

    for feedback in db.query(models.DocFeedback).filter(models.DocFeedback.doc_id == source.id).all():
        existing = (
            db.query(models.DocFeedback)
            .filter(models.DocFeedback.doc_id == target.id, models.DocFeedback.user_id == feedback.user_id)
            .first()
        )
        if existing:
            db.delete(feedback)
            transferred["skipped_duplicates"] += 1
            continue
        feedback.doc_id = target.id
        transferred["feedback"] += 1

    source.status = models.DocStatus.ARCHIVED
    source.content_markdown = _archive_source_content(source, target, note)
    source.updated_by = actor_id

    record_doc_version(db, target, action="updated", actor_id=actor_id, change_note=f"Merged duplicate doc #{source.id}", commit=False)
    record_doc_version(db, source, action="updated", actor_id=actor_id, change_note=f"Merged into doc #{target.id}", commit=False)

    try:
        safe_commit(db)
    except IntegrityError:
        db.rollback()
        raise
    db.refresh(target)
    db.refresh(source)
    return {
        "target": target,
        "source": source,
        "transferred": transferred,
        "preserved_reference_count": _preserved_reference_count(transferred),
    }


def doc_facets(
    db: Session,
    space_id: Optional[int] = None,
    project_id: Optional[int] = None,
    include_global: bool = False,
    global_only: bool = False,
) -> dict:
    """Distinct tag + classification counts for the scope, without loading bodies.

    Only the small ``tags`` / ``classification`` columns are read, so this stays
    cheap even with many large documents."""
    conds = _doc_filter_conditions(
        space_id, project_id, None, None, None, None, None, include_global, global_only,
    )
    tag_counts: dict = {}
    for (tags,) in db.query(models.Doc.tags).filter(*conds).all():
        for tag in (tags or "").split(","):
            cleaned = tag.strip()
            if cleaned:
                tag_counts[cleaned] = tag_counts.get(cleaned, 0) + 1
    class_rows = (
        db.query(models.Doc.classification, func.count(models.Doc.id))
        .filter(*conds, models.Doc.classification.isnot(None), models.Doc.classification != "")
        .group_by(models.Doc.classification)
        .all()
    )
    sort_key = lambda kv: (-kv[1], kv[0].lower())
    return {
        "tags": [{"value": k, "count": v} for k, v in sorted(tag_counts.items(), key=sort_key)],
        "classifications": [{"value": c, "count": n} for c, n in sorted(class_rows, key=sort_key)],
    }


def stats_overview(
    db: Session,
    space_id: Optional[int] = None,
    project_id: Optional[int] = None,
    include_global: bool = False,
    global_only: bool = False,
    most_viewed_limit: int = 8,
) -> dict:
    """Aggregate read statistics for an admin dashboard, scoped exactly like
    ``list_docs``/``doc_facets``. Returns totals, a per-status breakdown and the
    most-viewed docs — all from the small metadata columns (no bodies loaded)."""
    D = models.Doc
    conds = _doc_filter_conditions(
        space_id, project_id, None, None, None, None, None, include_global, global_only,
    )

    total_docs = db.query(func.count(D.id)).filter(*conds).scalar() or 0
    total_views = db.query(func.coalesce(func.sum(D.view_count), 0)).filter(*conds).scalar() or 0
    unique_visitors = (
        db.query(func.count(distinct(models.DocVisit.user_id)))
        .join(D, D.id == models.DocVisit.doc_id)
        .filter(*conds)
        .scalar()
        or 0
    )

    status_rows = (
        db.query(D.status, func.count(D.id))
        .filter(*conds)
        .group_by(D.status)
        .all()
    )
    by_status = {getattr(s, "value", s): n for s, n in status_rows}

    most_viewed_rows = (
        db.query(
            D.id, D.title, D.space_id, D.project_id, D.status,
            D.view_count, D.last_viewed_at,
        )
        .filter(*conds, func.coalesce(D.view_count, 0) > 0)
        .order_by(desc(D.view_count), D.id.desc())
        .limit(most_viewed_limit)
        .all()
    )
    most_viewed = [
        {
            "id": r.id,
            "title": r.title,
            "space_id": r.space_id,
            "project_id": r.project_id,
            "status": getattr(r.status, "value", r.status),
            "view_count": r.view_count or 0,
            "last_viewed_at": r.last_viewed_at,
        }
        for r in most_viewed_rows
    ]

    return {
        "total_docs": total_docs,
        "total_views": int(total_views),
        "unique_visitors": unique_visitors,
        "by_status": by_status,
        "most_viewed": most_viewed,
    }


def create_doc(db: Session, payload: schemas.DocCreate, actor_id: int, commit: bool = True) -> models.Doc:
    space = get_space(db, payload.space_id)
    project_id = space.project_id if space else None
    doc = models.Doc(
        uuid=str(uuid.uuid4()),
        title=payload.title,
        slug=_unique_doc_slug(db, payload.space_id, slugify(payload.title)),
        content_markdown=payload.content_markdown or "",
        space_id=payload.space_id,
        folder_id=payload.folder_id,
        project_id=project_id,
        classification=payload.classification,
        status=payload.status,
        tags=payload.tags,
        dir=payload.dir or "auto",
        language=payload.language,
        created_by=actor_id,
        updated_by=actor_id,
    )
    db.add(doc)
    db.flush()
    record_doc_version(db, doc, action="created", actor_id=actor_id, change_note="Created", commit=False)
    if commit:
        safe_commit(db)
        db.refresh(doc)
    return doc


def update_doc(db: Session, doc: models.Doc, payload: schemas.DocUpdate, actor_id: int, batch=None) -> models.Doc:
    data = payload.model_dump(exclude_unset=True)
    change_note = data.pop("change_note", None)

    # Moving to a different space re-homes the doc and refreshes project scope/slug.
    if "space_id" in data and data["space_id"] != doc.space_id:
        new_space = get_space(db, data["space_id"])
        if new_space is not None:
            previous_project_id = doc.project_id
            doc.project_id = new_space.project_id
            doc.slug = _unique_doc_slug(db, new_space.id, slugify(doc.title), exclude_id=doc.id)
            if "folder_id" not in data:
                data["folder_id"] = None
            # Requirement links are validated to be same-project on creation, so a
            # cross-project move invalidates them — otherwise readers in the new
            # project see the old project's requirement keys and titles.
            if previous_project_id != doc.project_id:
                db.query(models.DocRequirementLink).filter(
                    models.DocRequirementLink.doc_id == doc.id,
                ).delete(synchronize_session=False)

    if "title" in data and data["title"] and data["title"] != doc.title:
        doc.slug = _unique_doc_slug(db, data.get("space_id", doc.space_id), slugify(data["title"]), exclude_id=doc.id)

    for field, value in data.items():
        setattr(doc, field, value)
    doc.updated_by = actor_id
    # When the caller threads a notification batch, the watch broadcast queued here
    # is collected into it so it de-duplicates against the caller's mention notice.
    record_doc_version(db, doc, action="updated", actor_id=actor_id, change_note=change_note, commit=False, batch=batch)
    safe_commit(db)
    db.refresh(doc)
    return doc


def delete_doc(db: Session, doc: models.Doc) -> None:
    # Watches reference the doc by loose id (no FK), so clear them explicitly.
    watch_service.clear_watches(db, watch_service.DOC, doc.id)
    db.delete(doc)
    safe_commit(db)


# --------------------------------------------------------------------------- #
# Review rounds                                                                #
# --------------------------------------------------------------------------- #

def get_open_review_rounds(db: Session, doc_id: int) -> List[models.DocReviewRound]:
    """Every OPEN review round on a doc, oldest first.

    Invariant is one live round per doc, but nothing at the schema level enforces it,
    so two racing request-review calls can leave two behind — callers that need to
    detect (and heal) that state read it from here rather than trusting
    :func:`get_current_review_round`, which only sees the newest.
    """
    return (
        db.query(models.DocReviewRound)
        .filter(
            models.DocReviewRound.doc_id == doc_id,
            models.DocReviewRound.status == models.DocReviewRoundStatus.OPEN,
        )
        .order_by(models.DocReviewRound.id)
        .all()
    )


def get_current_review_round(db: Session, doc_id: int) -> Optional[models.DocReviewRound]:
    """The doc's single OPEN review round, if one is in flight."""
    return (
        db.query(models.DocReviewRound)
        .filter(
            models.DocReviewRound.doc_id == doc_id,
            models.DocReviewRound.status == models.DocReviewRoundStatus.OPEN,
        )
        .order_by(desc(models.DocReviewRound.id))
        .first()
    )


def list_review_rounds(db: Session, doc_id: int) -> List[models.DocReviewRound]:
    """All review rounds for a doc, newest first (current round included)."""
    return (
        db.query(models.DocReviewRound)
        .filter(models.DocReviewRound.doc_id == doc_id)
        .order_by(desc(models.DocReviewRound.id))
        .all()
    )


def open_review_round(
    db: Session,
    doc: models.Doc,
    *,
    requester_id: int,
    reviewer_ids: List[int],
    note: Optional[str],
    commit: bool = True,
) -> models.DocReviewRound:
    """Open a fresh review round, superseding any round still OPEN.

    Any prior open round is cancelled (so a doc only ever has one live round). The
    caller owns the doc status transition and reviewer notifications.
    """
    existing = get_current_review_round(db, doc.id)
    if existing is not None:
        existing.status = models.DocReviewRoundStatus.CANCELLED
        existing.resolution_note = "Superseded by a new review request"
        existing.resolved_at = datetime.now(timezone.utc)

    round_ = models.DocReviewRound(
        doc_id=doc.id,
        requested_by=requester_id,
        note=note,
        status=models.DocReviewRoundStatus.OPEN,
    )
    db.add(round_)
    db.flush()
    for uid in reviewer_ids:
        db.add(models.DocReviewAssignment(round_id=round_.id, reviewer_id=uid))
    if commit:
        safe_commit(db)
        db.refresh(round_)
    return round_


def recompute_round_status(round_: models.DocReviewRound) -> models.DocReviewRoundStatus:
    """Roll per-reviewer decisions up to the round status (does not commit).

    Any single "changes requested" resolves the round to CHANGES_REQUESTED; a round
    becomes APPROVED only once every reviewer has approved; otherwise it stays OPEN.
    """
    decisions = [a.decision for a in round_.assignments]
    if any(d == models.DocReviewDecision.CHANGES_REQUESTED for d in decisions):
        new_status = models.DocReviewRoundStatus.CHANGES_REQUESTED
    elif decisions and all(d == models.DocReviewDecision.APPROVED for d in decisions):
        new_status = models.DocReviewRoundStatus.APPROVED
    else:
        new_status = models.DocReviewRoundStatus.OPEN

    if new_status != round_.status:
        round_.status = new_status
        round_.resolved_at = (
            datetime.now(timezone.utc)
            if new_status != models.DocReviewRoundStatus.OPEN
            else None
        )
    return new_status


def record_review_decision(
    db: Session,
    round_: models.DocReviewRound,
    *,
    reviewer_id: int,
    decision: models.DocReviewDecision,
    comment: Optional[str],
    commit: bool = True,
) -> models.DocReviewAssignment:
    """Record one reviewer's verdict on the open round and re-roll the round status."""
    assignment = next(
        (a for a in round_.assignments if a.reviewer_id == reviewer_id), None
    )
    if assignment is None:
        raise ValueError("Reviewer is not assigned to this review round")
    assignment.decision = decision
    assignment.comment = comment
    assignment.decided_at = datetime.now(timezone.utc)
    db.flush()
    recompute_round_status(round_)
    if commit:
        safe_commit(db)
        db.refresh(round_)
    return assignment


def cancel_review_round(
    db: Session,
    round_: models.DocReviewRound,
    *,
    note: Optional[str] = None,
    commit: bool = True,
) -> models.DocReviewRound:
    """Withdraw an open round."""
    round_.status = models.DocReviewRoundStatus.CANCELLED
    round_.resolution_note = note
    round_.resolved_at = datetime.now(timezone.utc)
    if commit:
        safe_commit(db)
        db.refresh(round_)
    return round_


def serialize_review_round(round_: models.DocReviewRound) -> "schemas.DocReviewRoundView":
    """Build the API view for a round, including reviewer slots and tallies."""
    reviewers: List[schemas.DocReviewerView] = []
    approved = changes = pending = 0
    for a in round_.assignments:
        if a.decision == models.DocReviewDecision.APPROVED:
            approved += 1
        elif a.decision == models.DocReviewDecision.CHANGES_REQUESTED:
            changes += 1
        else:
            pending += 1
        reviewers.append(
            schemas.DocReviewerView(
                id=a.id,
                reviewer_id=a.reviewer_id,
                username=getattr(a.reviewer, "username", None),
                full_name=getattr(a.reviewer, "full_name", None),
                decision=a.decision,
                comment=a.comment,
                decided_at=a.decided_at,
            )
        )
    return schemas.DocReviewRoundView(
        id=round_.id,
        doc_id=round_.doc_id,
        status=round_.status,
        note=round_.note,
        resolution_note=round_.resolution_note,
        requested_by=round_.requested_by,
        requested_by_name=getattr(round_.requester, "full_name", None)
        or getattr(round_.requester, "username", None),
        created_at=round_.created_at,
        resolved_at=round_.resolved_at,
        reviewers=reviewers,
        approved_count=approved,
        changes_requested_count=changes,
        pending_count=pending,
    )


# --------------------------------------------------------------------------- #
# Living release notes                                                         #
# --------------------------------------------------------------------------- #

def get_release_note(db: Session, note_id: int) -> Optional[models.DocReleaseNote]:
    return db.query(models.DocReleaseNote).filter(models.DocReleaseNote.id == note_id).first()


def list_release_notes(
    db: Session,
    project_id: int,
    status: Optional[str] = None,
    limit: int = 100,
) -> List[models.DocReleaseNote]:
    query = db.query(models.DocReleaseNote).filter(models.DocReleaseNote.project_id == project_id)
    if status:
        query = query.filter(models.DocReleaseNote.status == models.DocReleaseNoteStatus(status))
    return query.order_by(desc(models.DocReleaseNote.created_at)).limit(limit).all()


def create_release_note(
    db: Session, payload: schemas.ReleaseNoteCreate, actor_id: int
) -> models.DocReleaseNote:
    note = models.DocReleaseNote(
        uuid=str(uuid.uuid4()),
        project_id=payload.project_id,
        title=payload.title.strip()[:255],
        version=(payload.version.strip()[:50] if payload.version else None),
        status=models.DocReleaseNoteStatus.DRAFT,
        content_markdown=payload.content_markdown or "",
        summary=payload.summary,
        range_start=payload.range_start,
        range_end=payload.range_end,
        source_data=payload.source_data,
        created_by=actor_id,
        updated_by=actor_id,
    )
    db.add(note)
    safe_commit(db)
    db.refresh(note)
    return note


def update_release_note(
    db: Session, note: models.DocReleaseNote, payload: schemas.ReleaseNoteUpdate, actor_id: int
) -> models.DocReleaseNote:
    # Title/version are already trimmed (and blanks normalised) by the schema
    # validators; only fields the client actually sent are applied.
    data = payload.model_dump(exclude_unset=True)
    for field, value in data.items():
        setattr(note, field, value)
    note.updated_by = actor_id
    safe_commit(db)
    db.refresh(note)
    return note


def publish_release_note(
    db: Session, note: models.DocReleaseNote, actor_id: int
) -> models.DocReleaseNote:
    from datetime import datetime, timezone

    note.status = models.DocReleaseNoteStatus.PUBLISHED
    # Preserve the original publish timestamp/author if it was already published
    # (re-publishing after an edit shouldn't rewrite history).
    if note.published_at is None:
        note.published_at = datetime.now(timezone.utc)
        note.published_by = actor_id
    note.updated_by = actor_id
    safe_commit(db)
    db.refresh(note)
    return note


def unpublish_release_note(
    db: Session, note: models.DocReleaseNote, actor_id: int
) -> models.DocReleaseNote:
    note.status = models.DocReleaseNoteStatus.DRAFT
    note.published_at = None
    note.published_by = None
    note.updated_by = actor_id
    safe_commit(db)
    db.refresh(note)
    return note


def delete_release_note(db: Session, note: models.DocReleaseNote) -> None:
    db.delete(note)
    safe_commit(db)


# --------------------------------------------------------------------------- #
# Granular sharing: grants + audit trail                                       #
# --------------------------------------------------------------------------- #

def list_share_grants(db: Session, doc_id: int) -> List[models.DocShareGrant]:
    """All grants for a doc, newest first, with subjects eager-loaded."""
    from sqlalchemy.orm import joinedload

    return (
        db.query(models.DocShareGrant)
        .options(
            joinedload(models.DocShareGrant.subject_user),
            joinedload(models.DocShareGrant.subject_project),
        )
        .filter(models.DocShareGrant.doc_id == doc_id)
        .order_by(desc(models.DocShareGrant.created_at), desc(models.DocShareGrant.id))
        .all()
    )


def get_share_grant(db: Session, doc_id: int, grant_id: int) -> Optional[models.DocShareGrant]:
    return (
        db.query(models.DocShareGrant)
        .filter(models.DocShareGrant.id == grant_id, models.DocShareGrant.doc_id == doc_id)
        .first()
    )


def add_share_grant(
    db: Session,
    doc: models.Doc,
    payload: schemas.DocShareGrantCreate,
    actor_id: int,
) -> models.DocShareGrant:
    """Create a grant, or refresh the expiry on an existing identical one
    (idempotent — adding the same subject twice updates rather than duplicates)."""
    existing = (
        db.query(models.DocShareGrant)
        .filter(
            models.DocShareGrant.doc_id == doc.id,
            models.DocShareGrant.grant_type == payload.grant_type,
            models.DocShareGrant.subject_user_id == payload.subject_user_id,
            models.DocShareGrant.subject_role == payload.subject_role,
            models.DocShareGrant.subject_project_id == payload.subject_project_id,
        )
        .first()
    )
    if existing is not None:
        # Only refresh the expiry when the caller actually sent one: overwriting with
        # the field's None default would silently turn every time-boxed grant into
        # permanent access whenever a client re-saves the grant list.
        if payload.expires_at is not None:
            existing.expires_at = payload.expires_at
        safe_commit(db)
        db.refresh(existing)
        return existing

    grant = models.DocShareGrant(
        doc_id=doc.id,
        grant_type=payload.grant_type,
        subject_user_id=payload.subject_user_id,
        subject_role=payload.subject_role,
        subject_project_id=payload.subject_project_id,
        expires_at=payload.expires_at,
        created_by=actor_id,
    )
    db.add(grant)
    try:
        safe_commit(db)
    except IntegrityError:
        db.rollback()
        raise
    db.refresh(grant)
    return grant


def delete_share_grant(db: Session, grant: models.DocShareGrant) -> None:
    db.delete(grant)
    safe_commit(db)


def clear_share_grants(db: Session, doc_id: int, only_role: bool = False) -> int:
    """Bulk-remove a doc's grants (all, or just ``role`` grants). Used when a
    doc is re-homed to another project, since role grants are scoped to the old
    project's role-holders. Returns the number removed."""
    query = db.query(models.DocShareGrant).filter(models.DocShareGrant.doc_id == doc_id)
    if only_role:
        query = query.filter(models.DocShareGrant.grant_type == "role")
    removed = query.delete(synchronize_session=False)
    if removed:
        safe_commit(db)
    return removed


def latest_share_audit_at(db: Session, doc_id: int, action: str, actor_id: Optional[int] = None):
    """Timestamp of the most recent audit row for a doc + action (optionally
    scoped to one actor), or None. Used to coalesce bursty access events."""
    query = db.query(models.DocShareAudit.created_at).filter(
        models.DocShareAudit.doc_id == doc_id,
        models.DocShareAudit.action == action,
    )
    if actor_id is not None:
        query = query.filter(models.DocShareAudit.actor_id == actor_id)
    row = query.order_by(
        desc(models.DocShareAudit.created_at), desc(models.DocShareAudit.id)
    ).first()
    return row[0] if row else None


def record_share_audit(
    db: Session,
    doc_id: int,
    actor_id: Optional[int],
    action: str,
    detail: Optional[str] = None,
) -> Optional[models.DocShareAudit]:
    """Append an audit-trail row. Best-effort: never raises into the request."""
    try:
        entry = models.DocShareAudit(
            doc_id=doc_id,
            actor_id=actor_id,
            action=action,
            detail=(detail or "")[:500] or None,
        )
        db.add(entry)
        safe_commit(db)
        db.refresh(entry)
        return entry
    except Exception:
        db.rollback()
        return None


def list_share_audit(db: Session, doc_id: int, limit: int = 100) -> List[models.DocShareAudit]:
    from sqlalchemy.orm import joinedload

    return (
        db.query(models.DocShareAudit)
        .options(joinedload(models.DocShareAudit.actor))
        .filter(models.DocShareAudit.doc_id == doc_id)
        .order_by(desc(models.DocShareAudit.created_at), desc(models.DocShareAudit.id))
        .limit(max(1, min(limit, 500)))
        .all()
    )

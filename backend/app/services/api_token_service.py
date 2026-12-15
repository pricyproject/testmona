"""API token issuance and verification.

Tokens are formatted as ``tmona_<32-char-random>``. We never store the raw
token — only a sha256 of it — so a database compromise doesn't leak usable
credentials. The plaintext is returned exactly once on creation.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple

from sqlalchemy.orm import Session

from ..models import ApiToken, User


TOKEN_PREFIX = "tmona_"
_SECRET_BYTES = 24  # 24 bytes => 32-char base64; plus 6-char prefix
# Rewriting last_used_at on every authenticated request turns each CI call
# into a DB write; one write per interval is enough for the management UI.
_LAST_USED_WRITE_INTERVAL = timedelta(minutes=5)


def generate_token() -> Tuple[str, str, str]:
    """Return ``(raw_token, prefix, token_hash)``.

    ``prefix`` is what we surface in management UIs to help a user identify
    the token (the first chars of the raw token, kept stable across sessions).
    """
    raw_secret = secrets.token_urlsafe(_SECRET_BYTES)
    raw_token = f"{TOKEN_PREFIX}{raw_secret}"
    prefix = raw_token[: len(TOKEN_PREFIX) + 4]  # e.g. "tmona_xKf3"
    token_hash = hashlib.sha256(raw_token.encode()).hexdigest()
    return raw_token, prefix, token_hash


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode()).hexdigest()


def looks_like_api_token(value: Optional[str]) -> bool:
    return bool(value and value.startswith(TOKEN_PREFIX))


def get_user_for_token(db: Session, raw_token: str) -> Optional[User]:
    """Resolve an API token to its owning user, updating last_used_at.

    Returns None when the token is unknown, revoked, or expired. Comparison
    uses a constant-time digest compare via ``hmac.compare_digest`` to avoid
    timing leaks even though the lookup column is already indexed by hash.
    """
    if not looks_like_api_token(raw_token):
        return None

    token_hash = hash_token(raw_token)
    token = (
        db.query(ApiToken)
        .filter(ApiToken.token_hash == token_hash)
        .first()
    )
    if token is None:
        return None

    # Defense-in-depth — even though the DB lookup is by hash, double-check
    # the hash hasn't been weakened by accidental case folding etc.
    if not hmac.compare_digest(token.token_hash, token_hash):
        return None
    if token.revoked_at is not None:
        return None
    if token.expires_at is not None:
        # SQLite (the default backend) returns naive datetimes even for
        # ``DateTime(timezone=True)`` columns; assume UTC so we never compare a
        # naive value against an aware ``now`` (which raises TypeError).
        expires_at = token.expires_at
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if expires_at <= datetime.now(timezone.utc):
            return None

    user_id = token.user_id
    user = db.query(User).filter(User.id == user_id).first()
    if user is None or not user.is_active:
        return None

    # Update last_used_at (throttled); failures shouldn't break the request,
    # and rejected authentications above never reach this write.
    now = datetime.now(timezone.utc)
    last_used_at = token.last_used_at
    if last_used_at is not None and last_used_at.tzinfo is None:
        last_used_at = last_used_at.replace(tzinfo=timezone.utc)
    if last_used_at is None or last_used_at <= now - _LAST_USED_WRITE_INTERVAL:
        try:
            token.last_used_at = now
            db.commit()
        except Exception:
            db.rollback()

    return user

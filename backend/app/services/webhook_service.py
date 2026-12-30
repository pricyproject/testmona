"""Outbound webhook delivery — HMAC-signed, persisted, retried.

Design notes:

- Every dispatch creates a ``WebhookDelivery`` row first so we have a durable
  record for redelivery and auditing even if the process dies mid-attempt.
- Delivery runs on a bounded in-process thread pool. There is no separate
  worker process, so retries are in-process with capped exponential backoff
  (1s → 5s, max 3 attempts, retryable statuses only). For higher
  reliability, swap the pool runner for a real queue (RQ/Celery) without
  touching the public surface of this module.
- Payloads are signed with ``X-Webhook-Signature: sha256=<hex>`` using the
  subscription's secret. Subscribers verify by computing the HMAC over
  ``"{X-Webhook-Timestamp}." + raw body``, so a captured delivery cannot be
  replayed later with a fresh timestamp.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional

import urllib3
from sqlalchemy.orm import Session

from ..database import SessionLocal
from ..features import is_feature_enabled
from ..models import WebhookDelivery, WebhookSubscription
from .webhook_security import resolve_webhook_target

logger = logging.getLogger(__name__)


SUPPORTED_EVENTS = {
    "test_run.completed",
    "defect.created",
    "defect.updated",
}

_BACKOFFS_SECONDS = (1, 5)
_MAX_ATTEMPTS = len(_BACKOFFS_SECONDS) + 1
_RESPONSE_BODY_CAP = 4000
_REQUEST_TIMEOUT_SECONDS = 10


def generate_secret() -> str:
    """Return a 64-char random secret suitable for HMAC signing."""
    return secrets.token_urlsafe(48)


def _sign(secret: str, body: bytes, timestamp: str) -> str:
    # The timestamp is part of the signed content so a captured delivery
    # cannot be replayed later with a fresh X-Webhook-Timestamp header.
    mac = hmac.new(secret.encode("utf-8"), f"{timestamp}.".encode("utf-8") + body, hashlib.sha256)
    return mac.hexdigest()


def _normalize_events(events: Iterable[str]) -> List[str]:
    cleaned: List[str] = []
    seen: set = set()
    for event in events or []:
        if not isinstance(event, str):
            continue
        key = event.strip()
        if not key or key in seen:
            continue
        if key not in SUPPORTED_EVENTS:
            raise ValueError(f"Unsupported webhook event: {key}")
        seen.add(key)
        cleaned.append(key)
    if not cleaned:
        raise ValueError("At least one event is required")
    return cleaned


def validate_events(events: Iterable[str]) -> List[str]:
    """Public wrapper for routes to validate event lists before persisting."""
    return _normalize_events(events)


def _deliver_once(url: str, secret: str, event: str, body: bytes, delivery_id: int) -> tuple[int, str]:
    target, addresses = resolve_webhook_target(url)
    timestamp = str(int(time.time()))
    signature = _sign(secret, body, timestamp)
    headers = {
        "Host": target.netloc,
        "Content-Type": "application/json",
        "User-Agent": "testmona-webhook/1.0",
        "X-Webhook-Event": event,
        "X-Webhook-Delivery": str(delivery_id),
        "X-Webhook-Timestamp": timestamp,
        "X-Webhook-Signature": f"sha256={signature}",
    }
    # Connect only to validated addresses, retaining the original TLS and HTTP identity.
    for index, address in enumerate(addresses):
        pool: urllib3.HTTPConnectionPool
        if target.scheme == "https":
            hostname = target.hostname.strip("[]").rstrip(".")
            pool = urllib3.HTTPSConnectionPool(
                address, target.port, server_hostname=hostname, assert_hostname=hostname,
                cert_reqs="CERT_REQUIRED",
            )
        else:
            pool = urllib3.HTTPConnectionPool(address, target.port)
        with pool:
            try:
                response = pool.urlopen(
                    "POST", target.request_uri, body=body, headers=headers,
                    timeout=_REQUEST_TIMEOUT_SECONDS, redirect=False, retries=False,
                    preload_content=False, decode_content=False,
                )
            except urllib3.exceptions.ConnectTimeoutError:
                if index + 1 < len(addresses):
                    continue
                raise
            with response:
                try:
                    data = response.read(_RESPONSE_BODY_CAP)
                except urllib3.exceptions.HTTPError:
                    # The receiver already acknowledged the POST. Never replay it
                    # just because reading the optional diagnostics failed.
                    data = b""
                return response.status, data.decode("utf-8", errors="replace").replace("\x00", "")
    raise OSError("No webhook addresses available")


def _run_delivery(delivery_id: int) -> None:
    """Run a single delivery (with retries) on a fresh DB session."""
    db: Session = SessionLocal()
    try:
        delivery = db.query(WebhookDelivery).filter(WebhookDelivery.id == delivery_id).first()
        if delivery is None:
            logger.warning("Webhook delivery %s vanished before dispatch", delivery_id)
            return
        if delivery.status != "pending":
            return
        event = delivery.event
        subscription_id = delivery.subscription_id
        body = json.dumps(delivery.payload, default=str, ensure_ascii=False).encode("utf-8")

        last_error: Optional[str] = None
        last_status: Optional[int] = None
        last_body: Optional[str] = None
        success = False

        target_url: Optional[str] = None
        for attempt_index in range(_MAX_ATTEMPTS):
            last_status = last_body = None
            subscription = db.get(WebhookSubscription, subscription_id, populate_existing=True)
            if not subscription or not subscription.is_active or not is_feature_enabled(subscription.project, "webhooks"):
                last_error = "Webhook missing or disabled"
                break
            if target_url is not None and subscription.url != target_url:
                last_error = "Webhook URL changed during delivery"
                break
            target_url, secret = subscription.url, subscription.secret
            # Only one worker may advance a pending delivery to this attempt.
            claimed = db.query(WebhookDelivery).filter_by(
                id=delivery_id, status="pending", attempts=attempt_index,
            ).update({"attempts": attempt_index + 1}, synchronize_session=False)
            if not claimed:
                return
            db.commit()
            try:
                last_status, last_body = _deliver_once(target_url, secret, event, body, delivery_id)
                if 200 <= last_status < 300:
                    success = True
                    break
                last_error = f"HTTP {last_status}"
                if 300 <= last_status < 400:
                    last_error += " (redirects are not followed)"
                    break
                if last_status < 500 and last_status not in {408, 429}:
                    break
            except ValueError as exc:
                last_error = str(exc)[:500]
                break
            except (urllib3.exceptions.HTTPError, OSError) as exc:
                last_error = f"Webhook connection failed: {type(exc).__name__}"
            # If there's a next attempt, back off.
            if attempt_index + 1 < _MAX_ATTEMPTS:
                time.sleep(_BACKOFFS_SECONDS[attempt_index])

        now = datetime.now(timezone.utc)
        db.query(WebhookDelivery).filter_by(id=delivery_id, status="pending").update({
            "status": "success" if success else "failed",
            "response_status": last_status, "response_body": last_body,
            "error": None if success else last_error,
            "delivered_at": now if success else None, "updated_at": now,
        }, synchronize_session=False)
        db.commit()
    except Exception:
        logger.exception("Unhandled error delivering webhook %s", delivery_id)
        try:
            db.rollback()
            db.query(WebhookDelivery).filter_by(id=delivery_id, status="pending").update(
                {"status": "failed", "error": "Internal delivery error", "updated_at": datetime.now(timezone.utc)}
            )
            db.commit()
        except Exception:
            logger.exception("Could not record failure for webhook delivery %s", delivery_id)
    finally:
        db.close()


# Bounded worker pool: a burst of events queues work instead of spawning an
# unbounded number of sleeping retry threads.
_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="webhook-delivery")


class DeliveryUnavailable(RuntimeError):
    """The delivery was recorded but the local worker pool could not start it."""


def _spawn(db: Session, delivery: WebhookDelivery) -> None:
    try:
        _EXECUTOR.submit(_run_delivery, delivery.id)
    except RuntimeError as exc:
        logger.exception("Could not schedule webhook delivery %s", delivery.id)
        delivery.status = "failed"
        delivery.error = "Unable to schedule delivery"
        db.commit()
        raise DeliveryUnavailable("Webhook delivery worker unavailable") from exc


def recover_orphaned_deliveries(db: Session) -> int:
    """Mark deliveries left ``pending`` by a previous process as failed.

    Delivery threads do not survive a restart, so any row still pending at
    startup will never complete on its own. Returns the number recovered.
    """
    now = datetime.now(timezone.utc)
    orphaned = db.query(WebhookDelivery).filter(WebhookDelivery.status == "pending").all()
    for delivery in orphaned:
        delivery.status = "failed"
        delivery.error = "Delivery interrupted by server restart"
        delivery.updated_at = now
    if orphaned:
        db.commit()
        logger.warning("Recovered %s orphaned webhook deliveries", len(orphaned))
    return len(orphaned)


def enqueue_delivery(db: Session, subscription: WebhookSubscription, event: str, payload: Dict[str, Any]) -> WebhookDelivery:
    """Persist a delivery row and kick off the dispatch thread.

    Returns the delivery so the caller can include its id in a response if
    desired (e.g. for redeliver / status checks).
    """
    delivery = WebhookDelivery(
        subscription_id=subscription.id,
        event=event,
        payload=payload,
        status="pending",
        attempts=0,
    )
    db.add(delivery)
    db.commit()
    db.refresh(delivery)
    _spawn(db, delivery)
    return delivery


def emit_event(db: Session, project_id: int, event: str, payload: Dict[str, Any]) -> int:
    """Fan an event out to every active subscription on the project matching it.

    Returns the number of deliveries enqueued. Never raises — webhook
    delivery is best-effort and must not block the originating business
    operation.
    """
    if event not in SUPPORTED_EVENTS:
        logger.warning("emit_event called with unsupported event %s", event)
        return 0
    try:
        subs = (
            db.query(WebhookSubscription)
            .filter(
                WebhookSubscription.project_id == project_id,
                WebhookSubscription.is_active == True,  # noqa: E712
            )
            .all()
        )
    except Exception:
        logger.exception("Failed to fetch webhook subscriptions for project %s", project_id)
        db.rollback()
        return 0

    count = 0
    for sub in subs:
        try:
            if event not in (sub.events or []) or not is_feature_enabled(sub.project, "webhooks"):
                continue
            enqueue_delivery(db, sub, event, payload)
            count += 1
        except Exception:
            logger.exception("Failed to enqueue webhook delivery for project %s", project_id)
            try:
                db.rollback()
            except Exception:
                pass
    return count


def redeliver(db: Session, delivery: WebhookDelivery) -> Optional[WebhookDelivery]:
    """Reset a delivery to pending and re-dispatch it."""
    claimed = db.query(WebhookDelivery).filter_by(id=delivery.id, status="failed").update({
        "status": "pending", "attempts": 0, "delivered_at": None,
        "response_status": None, "response_body": None, "error": None,
        "updated_at": datetime.now(timezone.utc),
    })
    if not claimed:
        db.rollback()
        return None
    db.commit()
    db.refresh(delivery)
    _spawn(db, delivery)
    return delivery

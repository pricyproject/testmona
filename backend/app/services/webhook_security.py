"""Validation helpers for outbound webhook targets."""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlsplit

from urllib3.exceptions import LocationParseError
from urllib3.util import Url, parse_url

from ..config import settings

_LOCAL_HOSTNAMES = {"localhost", "localhost.localdomain"}


def _is_blocked_ip(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return not ip.is_global or any(
        (
            ip.is_private,
            ip.is_loopback,
            ip.is_link_local,
            ip.is_multicast,
            ip.is_reserved,
            ip.is_unspecified,
        )
    )


def _resolve_host(hostname: str) -> list[str]:
    hostname = hostname.strip("[]")
    lowered = hostname.rstrip(".").lower()
    public_only = not settings.webhook_allow_private_urls
    if public_only and (lowered in _LOCAL_HOSTNAMES or lowered.endswith(".localhost")):
        raise ValueError("Webhook URL cannot target local or private network hosts")

    try:
        address = ipaddress.ip_address(lowered)
    except ValueError:
        pass
    else:
        if public_only and _is_blocked_ip(lowered):
            raise ValueError("Webhook URL cannot target local or private network hosts")
        return [str(address)]
    if public_only:
        # A numeric-looking host (decimal/hex/octal IPv4 forms such as
        # "2130706433" or "0x7f000001") that ipaddress cannot parse must not
        # fall through to DNS: different HTTP stacks interpret those forms
        # differently, and some resolve them to 127.0.0.1.
        labels = lowered.split(".")
        if all(label.isdigit() or (label.startswith("0x") and all(c in "0123456789abcdef" for c in label[2:])) for label in labels):
            raise ValueError("Webhook URL cannot target local or private network hosts")

    resolved = socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM)
    addresses = list(dict.fromkeys(result[4][0] for result in resolved))
    if not addresses:
        raise socket.gaierror("No addresses found")
    if public_only and any(_is_blocked_ip(ip) for ip in addresses):
        raise ValueError("Webhook URL cannot target local or private network hosts")
    return addresses


def _parse_target(value: str) -> Url:
    stripped = value.strip()
    parsed = urlsplit(stripped)
    if parsed.scheme.lower() not in {"http", "https"}:
        raise ValueError("Webhook URL must use http:// or https://")
    if not parsed.hostname:
        raise ValueError("Webhook URL must include a host")
    if parsed.username is not None or "\\" in stripped or "%" in parsed.netloc:
        raise ValueError("Webhook URL cannot include credentials")
    if "#" in stripped:
        raise ValueError("Webhook URL cannot include a fragment")
    if len(stripped) > 2048:
        raise ValueError("Webhook URL is too long")
    if any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in stripped):
        raise ValueError("Webhook URL cannot contain whitespace or control characters")
    try:
        port = parsed.port
        if port == 0 or parsed.netloc.endswith(":"):
            raise ValueError
    except ValueError as exc:
        raise ValueError("Webhook URL includes an invalid port") from exc
    # Privileged/non-HTTP service ports on public hosts (22, 2379, 9200, ...)
    # turn the webhook target into a port-scan oracle; only web ports pass.
    if port is not None and port < 1024 and port not in {80, 443} and not settings.webhook_allow_private_urls:
        raise ValueError("Webhook URL port is not allowed")
    try:
        target = parse_url(stripped)
    except LocationParseError as exc:
        raise ValueError("Invalid webhook URL") from exc
    if not target.hostname or not target.hostname.strip(".") or target.port != port:
        raise ValueError("Invalid webhook URL")
    return target


def normalize_webhook_url(value: str) -> str:
    target = _parse_target(value)
    try:
        _resolve_host(target.hostname)
    except socket.gaierror:
        # A temporary DNS failure need not prevent saving the subscription.
        pass
    return value.strip()


def resolve_webhook_target(value: str) -> tuple[Url, list[str]]:
    target = _parse_target(value)
    return target, _resolve_host(target.hostname)

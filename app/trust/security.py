"""HTTP-layer hardening for the FastAPI app.

 * SecurityHeadersMiddleware - CSP, nosniff, frame-deny, referrer & permissions policy, no-store on API.
 * RateLimitMiddleware       - in-memory sliding window per client IP; stricter bucket for expensive
                               endpoints (pipeline runs, screenshot extraction).
 * AccessTokenMiddleware     - site-wide Basic authentication, optional API token and origin checks.
 * validate_upload()         - size caps + magic-byte checks (images) + UTF-8/CSV/JSON checks.
 * SecretMaskingFilter       - masks API keys / tokens in every log record.
 * validate_post_urls()/clean_phrase() - input validation for user-supplied fields.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import threading
import time
from collections import defaultdict, deque
from typing import Deque, Dict, List, Tuple
from urllib.parse import urlsplit

from fastapi import HTTPException
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

MAX_DATA_UPLOAD = int(os.getenv("MAX_DATA_UPLOAD_BYTES", 5 * 1024 * 1024))   # CSV / JSON
MAX_IMAGE_UPLOAD = int(os.getenv("MAX_IMAGE_UPLOAD_BYTES", 8 * 1024 * 1024))  # per screenshot
MAX_IMAGES = int(os.getenv("MAX_IMAGES_PER_REQUEST", 10))

_IMAGE_MAGIC = {
    b"\x89PNG\r\n\x1a\n": "image/png",
    b"\xff\xd8\xff": "image/jpeg",
    b"RIFF": "image/webp",  # + 'WEBP' at offset 8
}
LINKEDIN_POST_RE = re.compile(r"^https://(www\.)?linkedin\.com/(posts|feed/update)/[^\s<>\"']+$", re.I)


# ------------------------------------------------------------------ input validation
def clean_phrase(phrase: str) -> str:
    p = re.sub(r"[\x00-\x1f\x7f]", " ", phrase or "")
    p = re.sub(r"\s+", " ", p).strip()
    if not (2 <= len(p) <= 200):
        raise HTTPException(422, "Phrase must be 2-200 characters.")
    return p


def validate_post_urls(urls: List[str], limit: int = 10) -> List[str]:
    clean = []
    for u in urls or []:
        u = u.strip()
        if not u:
            continue
        if not LINKEDIN_POST_RE.match(u):
            raise HTTPException(422, f"Not a LinkedIn post URL: {u[:80]}")
        clean.append(u)
    if len(clean) > limit:
        raise HTTPException(422, f"At most {limit} post URLs per run.")
    return clean


def validate_upload(raw: bytes, filename: str, kind: str) -> Tuple[bytes, str]:
    """kind = 'data' (csv/json) or 'image'. Returns (raw, detected content type)."""
    name = (filename or "").lower()
    if kind == "image":
        if len(raw) > MAX_IMAGE_UPLOAD:
            raise HTTPException(413, f"Image too large (max {MAX_IMAGE_UPLOAD // 1024 // 1024} MB).")
        for magic, mime in _IMAGE_MAGIC.items():
            if raw.startswith(magic) and (mime != "image/webp" or raw[8:12] == b"WEBP"):
                return raw, mime
        raise HTTPException(415, "Only PNG, JPEG or WEBP screenshots are accepted.")
    # data
    if len(raw) > MAX_DATA_UPLOAD:
        raise HTTPException(413, f"File too large (max {MAX_DATA_UPLOAD // 1024 // 1024} MB).")
    if not (name.endswith(".csv") or name.endswith(".json")):
        raise HTTPException(415, "Only .csv or .json files are accepted.")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as e:
        raise HTTPException(415, "File must be UTF-8 text.") from e
    if "\x00" in text:
        raise HTTPException(415, "Binary content is not allowed.")
    if name.endswith(".json"):
        try:
            json.loads(text)
        except json.JSONDecodeError as e:
            raise HTTPException(422, f"Invalid JSON: {e.msg}") from e
    return raw, "text/csv" if name.endswith(".csv") else "application/json"


# ------------------------------------------------------------------ middlewares
class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    CSP = ("default-src 'self'; script-src 'self'; "
           "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
           "font-src 'self' https://fonts.gstatic.com data:; "
           "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")

    async def dispatch(self, request: Request, call_next):
        resp = await call_next(request)
        resp.headers["Content-Security-Policy"] = self.CSP
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Referrer-Policy"] = "no-referrer"
        resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        resp.headers["Cross-Origin-Opener-Policy"] = "same-origin"
        if ("authorization" in request.headers or request.url.path.startswith("/api/")
                or resp.status_code in (401, 403, 429)):
            resp.headers["Cache-Control"] = "no-store"
        elif request.url.path in ("/", "/index.html", "/app.js", "/styles.css"):
            resp.headers["Cache-Control"] = "no-cache"
        return resp


class _SlidingWindow:
    def __init__(self):
        self.hits: Dict[Tuple[str, str], Deque[float]] = defaultdict(deque)
        self.lock = threading.Lock()

    def allow(self, key: Tuple[str, str], limit: int, *, record: bool = True) -> Tuple[bool, int]:
        now = time.monotonic()
        with self.lock:
            q = self.hits[key]
            while q and now - q[0] >= 60:
                q.popleft()
            if len(q) >= limit:
                return False, int(60 - (now - q[0])) + 1
            if record:
                q.append(now)
            elif not q:
                del self.hits[key]
            return True, 0


class RateLimitMiddleware(BaseHTTPMiddleware):
    EXPENSIVE = ("/api/runs", "/api/manual/extract-screenshot", "/api/evaluation/run")

    def __init__(self, app, general_per_min: int | None = None, expensive_per_min: int | None = None):
        super().__init__(app)
        self.general = general_per_min or int(os.getenv("RATE_LIMIT_PER_MIN", 120))
        self.expensive = expensive_per_min or int(os.getenv("RATE_LIMIT_RUNS_PER_MIN", 6))
        self.window = _SlidingWindow()

    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        if not path.startswith("/api/"):
            return await call_next(request)
        ip = request.client.host if request.client else "unknown"
        ok, retry = self.window.allow((ip, "general"), self.general)
        if ok and request.method == "POST" and path.startswith(self.EXPENSIVE):
            ok, retry = self.window.allow((ip, "expensive"), self.expensive)
        if not ok:
            return JSONResponse({"detail": "Rate limit exceeded, slow down."}, status_code=429,
                                headers={"Retry-After": str(retry)})
        return await call_next(request)


def auth_credentials() -> Tuple[bytes, bytes]:
    """Read server credentials without including their values in configuration errors."""
    user = os.getenv("APP_USERNAME", "").strip()
    password = os.getenv("APP_PASSWORD", "")
    if bool(user) != bool(password.strip()):
        raise RuntimeError("APP_USERNAME and APP_PASSWORD must be configured together.")
    if ":" in user:
        raise RuntimeError("APP_USERNAME cannot contain a colon.")
    basic = base64.b64encode(f"{user}:{password}".encode("utf-8")) if user else b""
    return basic, os.getenv("APP_ACCESS_TOKEN", "").strip().encode()


def _matches(value: str, expected: bytes) -> bool:
    # Compare fixed-length digests of the entire credential, including the username.
    return hmac.compare_digest(hashlib.sha256(value.encode()).digest(), hashlib.sha256(expected).digest())


def _same_origin(request: Request) -> bool:
    headers = request.headers
    if headers.get("sec-fetch-site") not in (None, "same-origin", "none"):
        return False
    target = request.url
    default_port = 443 if target.scheme == "https" else 80
    for name in ("origin", "referer"):
        for value in headers.getlist(name):
            try:
                source = urlsplit(value)
                if (source.scheme != target.scheme or not source.hostname or source.hostname != target.hostname
                        or source.username is not None
                        or (source.port if source.port is not None else default_port)
                        != (target.port if target.port is not None else default_port)):
                    return False
                if name == "origin" and (source.path or source.query or source.fragment):
                    return False
            except ValueError:
                return False
    # Non-browser clients may omit Origin, Referer and Fetch Metadata.
    return True


class AccessTokenMiddleware(BaseHTTPMiddleware):
    """Basic protects every path. A header token is an alternative on API routes only."""

    def __init__(self, app):
        super().__init__(app)
        self.limit = max(1, int(os.getenv("RATE_LIMIT_AUTH_PER_MIN", "10")))
        self.failures = _SlidingWindow()

    async def dispatch(self, request: Request, call_next):
        if request.method not in ("GET", "HEAD", "OPTIONS") and not _same_origin(request):
            return JSONResponse({"detail": "Cross-origin request denied."}, status_code=403)

        basic, token = auth_credentials()
        path = request.scope["path"]
        api = path.startswith("/api/")
        if basic or (token and api and path != "/api/config"):
            key = (request.client.host if request.client else "unknown", "auth")
            ok, retry = self.failures.allow(key, self.limit, record=False)
            if not ok:
                return JSONResponse({"detail": "Too many authentication attempts."}, status_code=429,
                                    headers={"Retry-After": str(retry)})

            scheme, _, credentials = request.headers.get("authorization", "").partition(" ")
            basic_ok = basic and scheme.lower() == "basic" and _matches(credentials.strip(), basic)
            token_ok = token and api and _matches(request.headers.get("x-access-token", ""), token)
            if not (basic_ok or token_ok):
                self.failures.allow(key, self.limit)
                headers = {"WWW-Authenticate": 'Basic realm="EDXSO", charset="UTF-8"'} if basic else {}
                return JSONResponse({"detail": "Authentication required."}, status_code=401, headers=headers)
        return await call_next(request)


# ------------------------------------------------------------------ logging
class SecretMaskingFilter(logging.Filter):
    PATTERNS = [
        re.compile(r"(apify_api_[A-Za-z0-9]{6})[A-Za-z0-9]+"),
        re.compile(r"(AIza[0-9A-Za-z_\-]{4})[0-9A-Za-z_\-]{20,}"),
        re.compile(r"((?:token|key|access_token)=)[^&\s\"']+", re.I),
        re.compile(r"((?:Bearer|x-goog-api-key:?)\s+)[A-Za-z0-9._\-]+", re.I),
        re.compile(r"((?:\bBasic\s+|x-access-token\s*:\s*))\S+", re.I),
    ]

    @classmethod
    def mask(cls, s: str) -> str:
        for p in cls.PATTERNS:
            s = p.sub(lambda m: m.group(1) + "***", s)
        return s

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
        except Exception:  # noqa: BLE001
            return True
        masked = self.mask(msg)
        if masked != msg:
            record.msg, record.args = masked, ()
        return True


def install_log_masking() -> None:
    f = SecretMaskingFilter()
    root = logging.getLogger()
    root.addFilter(f)
    for h in root.handlers:
        h.addFilter(f)
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access", "httpx", "app"):
        logging.getLogger(name).addFilter(f)

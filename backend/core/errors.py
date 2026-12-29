"""classifies failures as transient (worth retrying) or permanent, and turns them into user messages and HTTP errors"""

import asyncio
import re
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from fastapi import HTTPException
    from sqlalchemy.orm import Session

_PYDANTIC_AI_ERROR = "pydantic_ai.exceptions.ModelHTTPError"
_GEMINI_ERROR = "google.genai.errors.APIError"
_DOWNLOAD_GAVE_UP = "s3transfer.exceptions.RetriesExceededError"
# only the errors that pass on their own; a refusal such as PermissionDenied needs a fix from us
_QUEUE_DOWN = tuple(
    f"google.api_core.exceptions.{name}"
    for name in ("ServiceUnavailable", "DeadlineExceeded", "ResourceExhausted", "InternalServerError")
)
_STATUS_ERRORS = ("openai.APIStatusError", "anthropic.APIStatusError")

# provider statuses that mean "try again later" rather than "this request is wrong"
TRANSIENT_STATUSES = {408, 429}

# shown instead of "failed" while the queue still has an attempt left
RETRYING_MESSAGE = "Retrying after a temporary error"

DAILY_QUOTA_MESSAGE = "Your API key's daily quota is used up. Try again tomorrow."
NO_QUOTA_MESSAGE = "Your API key has no quota left. Check your plan and billing."
EMPTY_PDF_MESSAGE = "The PDF is empty. Please ensure it contains searchable text."
UNREADABLE_PDF_MESSAGE = "This PDF couldn't be read. It may be damaged."
UNREADABLE_REPLY_MESSAGE = "The AI model's reply couldn't be read. Try again."
MISSING_KEY_MESSAGE = "An AI provider API key is required. Add one in your settings."
INGEST_STOPPED_MESSAGE = "Processing stopped before it finished. Please try again."
QUEUE_FAILED_MESSAGE = "The job couldn't be queued. Try again shortly."
TIMED_OUT_MESSAGE = "Timed out"
CONNECTION_ERROR_MESSAGE = "Connection error"
INGEST_FAILED_MESSAGE = "Processing failed. Please try again."

_REJECTED = "The AI provider rejected the request (HTTP {status}). Check your API key and credit."
_PROVIDER_STATUS = "Provider returned HTTP {status}"
_STORAGE_STATUS = "File storage returned HTTP {status}"

_SHOWN_REASONS = {
    message.lower(): message
    for message in (
        DAILY_QUOTA_MESSAGE,
        NO_QUOTA_MESSAGE,
        EMPTY_PDF_MESSAGE,
        UNREADABLE_PDF_MESSAGE,
        UNREADABLE_REPLY_MESSAGE,
        MISSING_KEY_MESSAGE,
        INGEST_STOPPED_MESSAGE,
        QUEUE_FAILED_MESSAGE,
        TIMED_OUT_MESSAGE,
        CONNECTION_ERROR_MESSAGE,
    )
}
_SHOWN_STATUS_REASONS = {
    template: re.compile(re.escape(template).replace(re.escape("{status}"), r"(\d{3})"), re.IGNORECASE)
    for template in (_REJECTED, _PROVIDER_STATUS, _STORAGE_STATUS)
}

# openai "requests per day (RPD)", openrouter "free-models-per-day"
_PER_DAY = re.compile(r"per[ -]day|\b[RT]PD\b", re.IGNORECASE)
# openai "Please try again in 1m20.5s" or "in 350ms"; gemini "Please retry in 41.6s"
_RETRY_IN = re.compile(r"(?:try again|retry) in (?:(\d+)m)?(\d+(?:\.\d+)?)(ms|s)\b", re.IGNORECASE)


@dataclass(frozen=True)
class RateLimit:
    """a provider 429, read from its error body"""

    # waiting won't help today: a daily quota is spent, or the key has no quota at all
    exhausted: bool
    # seconds the provider asked to wait, when it said
    retry_after: float | None = None
    # user-facing reason, set when exhausted
    message: str | None = None


# a reset time already in the past reads as 0, which would retry in a tight loop
RATE_LIMIT_MIN_PAUSE_SECONDS = 1.0


class UserFacingError(ValueError):
    """a ValueError subclass whose message is written for the user and safe to show"""


def user_message(error: BaseException) -> str | None:
    """the message of a plain ValueError or UserFacingError; subclasses like pydantic's can echo internal values"""
    if (type(error) is ValueError or isinstance(error, UserFacingError)) and str(error):
        return str(error)
    return None


def iter_causes(error: BaseException, max_depth: int = 8) -> Iterator[BaseException]:
    """yield the error and what it wraps: tenacity and s3transfer retries, `raise from`, and re-raises in except blocks"""
    from tenacity import RetryError

    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen and len(seen) < max_depth:
        seen.add(id(current))
        yield current
        if isinstance(current, RetryError):
            current = current.last_attempt.exception()
        elif isinstance(current, _loaded(_DOWNLOAD_GAVE_UP)):
            current = current.last_exception
        else:
            current = current.__cause__ or current.__context__


def _loaded(*names: str) -> tuple[type, ...]:
    """the named error classes whose library is already loaded; an error can't come from one that isn't"""
    # never import these here: loading a provider's library takes over 10 seconds on cloud run and stalls every request
    classes = (getattr(sys.modules.get(module), name, None) for module, name in (n.rsplit(".", 1) for n in names))
    return tuple(c for c in classes if c is not None)


def provider_status(error: BaseException, ai_only: bool = False) -> int | None:
    """http status returned by an upstream provider (ai providers, and r2 unless ai_only)"""
    import httpx
    from botocore.exceptions import ClientError as BotoClientError

    for e in iter_causes(error):
        if isinstance(e, _loaded(*_STATUS_ERRORS, _PYDANTIC_AI_ERROR)):
            return e.status_code
        if isinstance(e, _loaded(_GEMINI_ERROR)):
            return e.code
        if isinstance(e, httpx.HTTPStatusError):
            return e.response.status_code
        if isinstance(e, BotoClientError) and not ai_only:
            return e.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    return None


def rate_limit(error: BaseException) -> RateLimit | None:
    """the 429 an ai provider returned somewhere in this error's chain"""
    causes = list(iter_causes(error))
    # pydantic ai raises ModelHTTPError from the sdk error, which is the one that carries the headers
    for e in causes:
        if isinstance(e, _loaded(_GEMINI_ERROR)) and e.code == 429:
            return _gemini_rate_limit(e)
        if isinstance(e, _loaded(*_STATUS_ERRORS)) and e.status_code == 429:
            return _openai_rate_limit(e)
    for e in causes:
        if isinstance(e, _loaded(_PYDANTIC_AI_ERROR)) and e.status_code == 429:
            return _body_rate_limit(e.body)
    return None


def _gemini_rate_limit(e: Any) -> RateLimit:
    # body: {"error": {"message", "details": [QuotaFailure {violations: [{quotaId}]}, RetryInfo {retryDelay}]}}
    body = e.details if isinstance(e.details, dict) else {}
    body = body.get("error", body) if isinstance(body.get("error"), dict) else body
    details = body.get("details") if isinstance(body.get("details"), list) else []
    quota_ids: list[str] = []
    retry_after = None
    for item in details:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("@type", ""))
        if kind.endswith("QuotaFailure"):
            quota_ids += [str(v.get("quotaId", "")) for v in item.get("violations") or [] if isinstance(v, dict)]
        elif kind.endswith("RetryInfo"):
            retry_after = _seconds(str(item.get("retryDelay", "")).removesuffix("s"))
    # gemini sends a retryDelay for daily quotas too, so the quota id decides
    if any("perday" in q.lower() for q in quota_ids):
        return RateLimit(exhausted=True, message=DAILY_QUOTA_MESSAGE)
    if retry_after is None:
        retry_after = _retry_in(str(body.get("message") or e.message or ""))
    return RateLimit(exhausted=False, retry_after=retry_after)


def _openai_rate_limit(e: Any) -> RateLimit:
    # openai body: {"message", "type", "code"}; openrouter: {"code": 429, "message", "metadata": {"headers"}};
    # anthropic: {"type": "error", "error": {"type", "message"}}
    body = e.body if isinstance(e.body, dict) else {}
    body = body["error"] if isinstance(body.get("error"), dict) else body
    message = str(body.get("message") or "")
    if "insufficient_quota" in (body.get("code"), body.get("type"), getattr(e, "code", None)):
        return RateLimit(exhausted=True, message=NO_QUOTA_MESSAGE)
    if _PER_DAY.search(message):
        return RateLimit(exhausted=True, message=DAILY_QUOTA_MESSAGE)

    headers = e.response.headers
    retry_after = None
    if headers.get("retry-after-ms"):
        ms = _seconds(headers["retry-after-ms"])
        retry_after = ms / 1000 if ms is not None else None
    if retry_after is None:
        retry_after = _seconds(headers.get("retry-after") or "")
    if retry_after is None:
        metadata = body.get("metadata") if isinstance(body.get("metadata"), dict) else {}
        reset_ms = _seconds(str((metadata.get("headers") or {}).get("X-RateLimit-Reset", "")))
        if reset_ms is not None:
            retry_after = max(reset_ms / 1000 - time.time(), 0.0)
    if retry_after is None:
        retry_after = _retry_in(message)
    return RateLimit(exhausted=False, retry_after=retry_after)


def _body_rate_limit(body: Any) -> RateLimit:
    # no sdk error underneath, e.g. openrouter's error inside a 200 reply, so only the message is left
    if isinstance(body, dict):
        body = body["error"] if isinstance(body.get("error"), dict) else body
        body = body.get("message")
    message = str(body or "")
    if _PER_DAY.search(message):
        return RateLimit(exhausted=True, message=DAILY_QUOTA_MESSAGE)
    return RateLimit(exhausted=False, retry_after=_retry_in(message))


def _seconds(value: str) -> float | None:
    try:
        seconds = float(value)
    except (TypeError, ValueError):
        return None
    return seconds if seconds >= 0 else None


def _retry_in(message: str) -> float | None:
    match = _RETRY_IN.search(message)
    if not match:
        return None
    minutes, amount, unit = match.groups()
    seconds = float(amount) / 1000 if unit.lower() == "ms" else float(amount)
    return seconds + 60 * int(minutes or 0)


def _is_network_error(e: BaseException) -> bool:
    import httpx
    from botocore import exceptions as boto_errors
    from sqlalchemy import exc as sa_errors

    return isinstance(
        e,
        (
            TimeoutError,
            asyncio.TimeoutError,
            ConnectionError,
            httpx.TransportError,
            *_loaded(
                "httpx2.TransportError",  # the gemini client raises these unwrapped
                "openai.APIConnectionError",  # includes APITimeoutError
                "anthropic.APIConnectionError",
            ),
            boto_errors.ConnectionError,
            boto_errors.HTTPClientError,
            boto_errors.IncompleteReadError,
            sa_errors.OperationalError,
            sa_errors.DisconnectionError,
            sa_errors.TimeoutError,
        ),
    )


def _is_queue_down(error: BaseException) -> bool:
    return any(isinstance(e, _loaded(*_QUEUE_DOWN)) for e in iter_causes(error))


def is_transient(error: BaseException) -> bool:
    """timeouts, dropped connections, rate limits, provider 5xx and a job queue that is down; everything else is permanent"""
    limit = rate_limit(error)
    if limit is not None:
        return not limit.exhausted
    status = provider_status(error)
    if status is not None:
        return status in TRANSIENT_STATUSES or status >= 500
    return _is_queue_down(error) or any(_is_network_error(e) for e in iter_causes(error))


def ai_rejection(error: BaseException) -> str | None:
    """user-facing reason when the ai provider refused the request itself, such as a bad key or no credit"""
    status = provider_status(error, ai_only=True)
    if status is None or not 400 <= status <= 404:
        return None
    return _REJECTED.format(status=status)


def is_refusal(error: BaseException) -> bool:
    """the AI provider would refuse every later request too: a bad key, no credit or a spent daily quota"""
    limit = rate_limit(error)
    return ai_rejection(error) is not None or (limit is not None and limit.exhausted)


def describe_error(error: BaseException) -> str:
    """short, user-safe summary; provider messages can echo request details, so they are left out"""
    limit = rate_limit(error)
    if limit is not None and limit.message:
        return limit.message
    rejection = ai_rejection(error)
    if rejection is not None:
        return rejection
    status = provider_status(error, ai_only=True)
    if status is not None:
        return _PROVIDER_STATUS.format(status=status)
    status = provider_status(error)
    if status is not None:
        return _STORAGE_STATUS.format(status=status)
    if _is_queue_down(error):
        return QUEUE_FAILED_MESSAGE
    for e in iter_causes(error):
        if isinstance(e, (TimeoutError, asyncio.TimeoutError)) or "Timeout" in type(e).__name__:
            return TIMED_OUT_MESSAGE
        if _is_network_error(e):
            return CONNECTION_ERROR_MESSAGE
    causes = list(iter_causes(error))
    for e in causes:
        if isinstance(e, UserFacingError):
            return str(e)
    return user_message(causes[-1]) or type(causes[-1]).__name__


def shown_failure_reason(saved: Any) -> str:
    """a failed job's saved reason if it is one of our fixed messages; old rows hold raw exception text, or our messages in lowercase"""
    if not isinstance(saved, str):
        return INGEST_FAILED_MESSAGE
    if saved.lower() in _SHOWN_REASONS:
        return _SHOWN_REASONS[saved.lower()]
    for template, pattern in _SHOWN_STATUS_REASONS.items():
        if match := pattern.fullmatch(saved):
            return template.format(status=match[1])
    return INGEST_FAILED_MESSAGE


def to_http_error(error: BaseException, action: str) -> "HTTPException":
    """map a request failure to a status the client can act on, never echoing internal exception text"""
    import logging

    from fastapi import HTTPException
    from sqlalchemy import exc as sa_errors

    logger = logging.getLogger(__name__)
    failed = f"{action[0].upper()}{action[1:]} failed"

    def log_cause(status: int):
        logger.warning(f"{action} returned {status}: {describe_error(error)}", exc_info=error)

    if isinstance(error, HTTPException):
        return error

    # a storage 4xx is our misconfiguration, not the caller's, so only ai providers map to 400
    rejection = ai_rejection(error)
    if rejection is not None:
        log_cause(400)
        return HTTPException(status_code=400, detail=f"{failed}: {rejection}")
    if provider_status(error, ai_only=True) == 429:
        log_cause(429)
        limit = rate_limit(error)
        if limit is not None and limit.message:
            return HTTPException(status_code=429, detail=f"{failed}: {limit.message}")
        return HTTPException(status_code=429, detail=f"{failed}: The AI provider is rate limiting. Try again shortly.")
    if is_transient(error):
        log_cause(503)
        return HTTPException(status_code=503, detail=f"{failed}: A dependency is unavailable. Try again shortly.")

    causes = list(iter_causes(error))
    if any(isinstance(e, sa_errors.DataError) for e in causes):
        log_cause(400)
        return HTTPException(status_code=400, detail=f"{failed}: Invalid request data")
    # our own ValueErrors carry user-facing messages (missing byok key, malformed id)
    message = user_message(causes[-1])
    if message:
        # a UserFacingError is the caller's mistake; a plain ValueError can also be a bug of ours
        if not isinstance(causes[-1], UserFacingError):
            log_cause(400)
        return HTTPException(status_code=400, detail=f"{failed}: {message}")

    logger.error(f"{action} failed: {describe_error(error)}", exc_info=error)
    return HTTPException(status_code=500, detail=failed)


@contextmanager
def http_errors(action: str, db: "Session | None" = None) -> Iterator[None]:
    """raises a route's failure as its http error, after rolling back `db` if given"""
    try:
        yield
    except Exception as e:  # noqa: BLE001 (anything not caught here reaches the client as a bare 500 with no reason)
        if db is not None:
            db.rollback()
        raise to_http_error(e, action)

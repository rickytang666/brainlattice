"""a failed job's saved reason reaches the user only when it is one of our fixed messages."""

import httpx
import pytest

from core import errors
from core.errors import INGEST_FAILED_MESSAGE, describe_error, shown_failure_reason
from core.llm_key import require_llm_key
from services.llm.chunk_extractor import ExtractionParseError
from services.stuck_jobs import INGEST_STOPPED_MESSAGE
from services.task_orchestrator import QUEUE_FAILED_MESSAGE


def provider_error(status):
    request = httpx.Request("POST", "https://provider.invalid/v1")
    return httpx.HTTPStatusError("raw", request=request, response=httpx.Response(status, request=request))


def missing_key():
    with pytest.raises(errors.UserFacingError) as raised:
        require_llm_key(None)
    return raised.value


@pytest.mark.parametrize(
    "error",
    [
        provider_error(401),
        provider_error(500),
        TimeoutError("read timed out after 30s on 10.0.0.4"),
        ConnectionError("connection to 10.0.0.4 refused"),
        ValueError(errors.EMPTY_PDF_MESSAGE),
        errors.UserFacingError(errors.UNREADABLE_PDF_MESSAGE),
        ExtractionParseError(),
    ],
    ids=["rejected", "provider status", "timeout", "connection", "empty pdf", "damaged pdf", "unreadable reply"],
)
def test_a_reason_the_user_can_act_on_is_shown_as_saved(error):
    saved = describe_error(error)

    assert shown_failure_reason(saved) == saved != INGEST_FAILED_MESSAGE


def test_a_missing_key_is_shown_as_saved():
    saved = describe_error(missing_key())

    assert shown_failure_reason(saved) == saved


@pytest.mark.parametrize(
    "saved",
    [
        errors.DAILY_QUOTA_MESSAGE,
        errors.NO_QUOTA_MESSAGE,
        INGEST_STOPPED_MESSAGE,
        QUEUE_FAILED_MESSAGE,
        "File storage returned HTTP 403",
    ],
)
def test_fixed_messages_are_shown_as_saved(saved):
    assert shown_failure_reason(saved) == saved


@pytest.mark.parametrize(
    ("saved", "shown"),
    [
        ("your api key's daily quota is used up. try again tomorrow.", errors.DAILY_QUOTA_MESSAGE),
        ("your api key has no quota left. check your plan and billing.", errors.NO_QUOTA_MESSAGE),
        ("the PDF is empty. Please ensure it contains searchable text.", errors.EMPTY_PDF_MESSAGE),
        ("this pdf couldn't be read. it may be damaged.", errors.UNREADABLE_PDF_MESSAGE),
        ("the ai model's reply couldn't be read. try again.", errors.UNREADABLE_REPLY_MESSAGE),
        ("an ai provider api key is required. add one in your settings.", errors.MISSING_KEY_MESSAGE),
        ("processing stopped before it finished. please try again.", INGEST_STOPPED_MESSAGE),
        ("the job couldn't be queued. try again shortly.", QUEUE_FAILED_MESSAGE),
        ("timed out", "Timed out"),
        ("connection error", "Connection error"),
        (
            "the ai provider rejected the request (http 401). check your api key and credit.",
            "The AI provider rejected the request (HTTP 401). Check your API key and credit.",
        ),
        ("provider returned http 500", "Provider returned HTTP 500"),
        ("file storage returned http 403", "File storage returned HTTP 403"),
    ],
)
def test_a_message_saved_in_lowercase_is_shown_in_sentence_case(saved, shown):
    assert shown_failure_reason(saved) == shown


@pytest.mark.parametrize(
    "saved",
    [
        "Incorrect API key provided: sk-proj-abc123",
        "provider returned http 401: Incorrect API key provided: sk-proj-abc123",
        "provider returned http 401\nIncorrect API key provided: sk-proj-abc123",
        '(psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint "uq_graph_nodes"',
        describe_error(ValueError("No project_id found in metadata for job 7f3a. Cannot process file.")),
        describe_error(KeyError("nodes")),
        "",
        None,
        {"message": "raw"},
    ],
    ids=["key", "status then key", "second line", "database", "internal", "class name", "empty", "none", "not text"],
)
def test_anything_else_gets_the_plain_fallback(saved):
    assert shown_failure_reason(saved) == INGEST_FAILED_MESSAGE

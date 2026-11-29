"""a per-minute 429 pauses the export and costs no attempts; a spent daily quota stops it at once.
each provider's error body is what tells the two apart."""
import asyncio
import time

import httpx
import openai
import pytest
from google.genai import errors as genai_errors

from core.errors import (
    DAILY_QUOTA_MESSAGE,
    NO_QUOTA_MESSAGE,
    RateLimit,
    describe_error,
    is_transient,
    rate_limit,
    to_http_error,
)
from export_harness import export_meta, harness, run_until_done, timeout  # noqa: F401 (harness is a fixture)
from services import export_processor
from services.export_processor import MAX_NOTE_ATTEMPTS
from services.llm.note_service import NodeNoteService

OPENAI_REQUEST = httpx.Request("POST", "https://api.openai.com/v1/embeddings")
OPENROUTER_REQUEST = httpx.Request("POST", "https://openrouter.ai/api/v1/chat/completions")


def gemini_429(quota_id="GenerateRequestsPerMinutePerProjectPerModel-FreeTier", retry_delay="0.05s"):
    details = [
        {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            "violations": [
                {
                    "quotaMetric": "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                    "quotaId": quota_id,
                    "quotaValue": "20",
                }
            ],
        },
        {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": retry_delay},
    ]
    body = {
        "error": {
            "code": 429,
            "message": "You exceeded your current quota, please check your plan and billing details.",
            "status": "RESOURCE_EXHAUSTED",
            "details": details,
        }
    }
    return genai_errors.ClientError(429, body)


def gemini_daily_429():
    # gemini still sends a retryDelay when the daily quota is the one spent
    return gemini_429(quota_id="GenerateRequestsPerDayPerProjectPerModel-FreeTier", retry_delay="41s")


def openai_429(message, code="rate_limit_exceeded", type_="requests", headers=None):
    response = httpx.Response(429, headers=headers or {}, request=OPENAI_REQUEST)
    return openai.RateLimitError(message, response=response, body={"message": message, "type": type_, "code": code})


def openrouter_429(message, reset_ms=None):
    body = {"code": 429, "message": message}
    if reset_ms is not None:
        body["metadata"] = {"headers": {"X-RateLimit-Limit": "20", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(reset_ms)}}
    return openai.RateLimitError(message, response=httpx.Response(429, request=OPENROUTER_REQUEST), body=body)


def wrapped(error):
    """how the embedding service re-raises a provider error"""
    try:
        raise error
    except Exception:
        try:
            raise Exception("failed to get batch embeddings: 429")
        except Exception as outer:
            return outer


class TestClassification:
    @pytest.mark.parametrize(
        "error,retry_after",
        [
            (gemini_429(retry_delay="12s"), 12.0),
            (openai_429("Rate limit reached on requests per min (RPM): Limit 3.", headers={"retry-after-ms": "1500"}), 1.5),
            (openai_429("Rate limit reached on requests per min (RPM): Limit 3.", headers={"retry-after": "7"}), 7.0),
            (openai_429("Rate limit reached on tokens per min (TPM). Please try again in 1m20.5s."), 80.5),
            (openai_429("Rate limit reached on tokens per min (TPM). Please try again in 350ms."), 0.35),
            (openrouter_429("Rate limit exceeded: free-models-per-min."), None),
        ],
    )
    def test_per_minute_limit_waits_and_stays_transient(self, error, retry_after):
        limit = rate_limit(error)
        assert limit is not None and not limit.exhausted
        assert limit.retry_after == pytest.approx(retry_after) if retry_after is not None else limit.retry_after is None
        assert is_transient(error)

    def test_openrouter_reset_header_gives_the_wait(self):
        error = openrouter_429("Rate limit exceeded: free-models-per-min.", reset_ms=int((time.time() + 30) * 1000))
        assert rate_limit(error).retry_after == pytest.approx(30, abs=2)

    @pytest.mark.parametrize(
        "error,message",
        [
            (gemini_daily_429(), DAILY_QUOTA_MESSAGE),
            (openai_429("Rate limit reached for gpt-4o-mini on requests per day (RPD): Limit 200, Used 200."), DAILY_QUOTA_MESSAGE),
            (openai_429("You exceeded your current quota.", code="insufficient_quota", type_="insufficient_quota"), NO_QUOTA_MESSAGE),
            (openrouter_429("Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day"), DAILY_QUOTA_MESSAGE),
        ],
    )
    def test_spent_quota_is_permanent_with_a_user_message(self, error, message):
        limit = rate_limit(error)
        assert limit is not None and limit.exhausted
        assert not is_transient(error)
        assert describe_error(error) == message
        assert to_http_error(error, "export").detail == f"export failed: {message}"

    def test_found_through_a_wrapping_exception(self):
        assert rate_limit(wrapped(gemini_daily_429())).exhausted
        assert not is_transient(wrapped(gemini_daily_429()))

    def test_other_errors_are_not_rate_limits(self):
        assert rate_limit(genai_errors.ServerError(503, {"error": {"code": 503}})) is None
        assert rate_limit(timeout()) is None
        assert rate_limit(ValueError("x")) is None

    def test_429_without_a_readable_body_is_a_plain_rate_limit(self):
        error = openai.RateLimitError("slow down", response=httpx.Response(429, request=OPENAI_REQUEST), body=None)
        assert rate_limit(error) == RateLimit(exhausted=False)
        assert is_transient(error)


class TestNoteServiceRetries:
    @pytest.mark.parametrize("make_error", [gemini_429, gemini_daily_429])
    def test_429_is_not_retried_inside_the_note_call(self, make_error):
        service = NodeNoteService.__new__(NodeNoteService)
        service.model_id = "m"
        calls = []

        async def generate_content(**kwargs):
            calls.append(1)
            raise make_error()

        service.client = type("C", (), {"aio": type("A", (), {"models": type("M", (), {"generate_content": staticmethod(generate_content)})})})()
        with pytest.raises(genai_errors.ClientError):
            asyncio.run(service._generate_content_with_retry("p", {}))
        assert len(calls) == 1


class TestExportBackoff:
    def test_per_minute_limit_pauses_the_round_without_using_attempts(self, harness):
        concepts = [f"concept {i:02d}" for i in range(6)]
        processor, project, nodes, *_ = harness(
            concepts, {"concept 00": [lambda: gemini_429(retry_delay="0.2s")]}, delay=0.01
        )

        result = run_until_done(processor)

        assert result["export_status"] == "assembly_completed"
        assert export_meta(project)["failed_notes"] == 0
        assert "concept 00" not in export_meta(project)["note_failures"]
        assert processor.note_service.calls["concept 00"] == 2
        # nothing started during the pause, and the limited note went again after it
        starts = processor.note_service.started
        limited_at = starts[0][1] + 0.01
        retry_at = [t for cid, t in starts if cid == "concept 00"][1]
        assert retry_at - limited_at >= 0.18
        assert not [t for _, t in starts if limited_at < t < limited_at + 0.18]

    def test_no_retry_after_falls_back_to_a_short_backoff(self, harness, monkeypatch):
        monkeypatch.setattr(export_processor, "RATE_LIMIT_BACKOFF_SECONDS", 0.05)
        error = lambda: openrouter_429("Rate limit exceeded: free-models-per-min.")  # noqa: E731
        processor, project, *_ = harness(["grana", "stroma"], {"stroma": [error, error]})

        start = time.perf_counter()
        run_until_done(processor)

        # 0.05s then 0.1s
        assert time.perf_counter() - start >= 0.14
        assert processor.note_service.calls["stroma"] == 3
        assert export_meta(project)["failed_notes"] == 0

    def test_pause_capped_at_the_maximum(self, harness, monkeypatch):
        monkeypatch.setattr(export_processor, "RATE_LIMIT_MAX_PAUSE_SECONDS", 0.05)
        processor, project, *_ = harness(["stroma"], {"stroma": [lambda: gemini_429(retry_delay="3600s")]})

        start = time.perf_counter()
        run_until_done(processor)

        assert time.perf_counter() - start < 1
        assert export_meta(project)["failed_notes"] == 0

    def test_a_note_limited_past_its_retries_uses_an_attempt(self, harness, monkeypatch):
        monkeypatch.setattr(export_processor, "RATE_LIMIT_RETRIES", 2)
        limited = lambda: gemini_429(retry_delay="0s")  # noqa: E731
        processor, project, *_ = harness(["grana", "stroma"], {"stroma": limited})

        run_until_done(processor)

        # each attempt makes the first call plus its rate-limit retries
        assert processor.note_service.calls["stroma"] == MAX_NOTE_ATTEMPTS * 3
        assert export_meta(project)["note_failures"]["stroma"]["attempts"] == MAX_NOTE_ATTEMPTS
        assert export_meta(project)["failed_notes"] == 1

    def test_limited_note_left_pending_at_the_deadline(self, harness, monkeypatch):
        monkeypatch.setattr(export_processor, "NOTE_CONCURRENCY", 1)
        monkeypatch.setattr(export_processor, "NOTE_TIME_BUDGET_SECONDS", 0.05)
        concepts = ["a", "b"]
        processor, project, nodes, _, enqueued = harness(concepts, {"b": [lambda: gemini_429(retry_delay="0.1s")]})

        first = asyncio.run(processor.process())

        # b's retry would start past the budget, so it waits for the next dispatch with no attempt spent
        assert first["export_status"] == "batch_partial"
        assert enqueued
        # the hold goes to the enqueued dispatch, which is the one that picks b up
        assert harness.hold.token == processor.hold_token
        assert "b" not in export_meta(project)["note_failures"]
        assert run_until_done(processor)["export_status"] == "assembly_completed"
        assert export_meta(project)["failed_notes"] == 0
        assert harness.hold.token is None


class TestDailyQuota:
    @pytest.mark.parametrize(
        "make_error",
        [
            gemini_daily_429,
            lambda: openrouter_429("Rate limit exceeded: free-models-per-day."),
            lambda: openai_429("Rate limit reached on requests per day (RPD): Limit 200, Used 200."),
        ],
    )
    def test_spent_quota_stops_the_export_with_no_more_calls(self, harness, monkeypatch, make_error):
        monkeypatch.setattr(export_processor, "NOTE_CONCURRENCY", 2)
        concepts = [f"concept {i:02d}" for i in range(20)]
        processor, project, nodes, storage, enqueued = harness(concepts, {"concept 01": make_error}, delay=0.01)

        result = run_until_done(processor)

        meta = export_meta(project)
        assert result["export_status"] == "failed"
        assert meta["status"] == "failed"
        assert DAILY_QUOTA_MESSAGE in meta["error"]
        assert not storage.uploads and not enqueued
        # no call starts once the quota error is back, and the limited note keeps its attempts
        starts = processor.note_service.started
        quota_at = next(t for cid, t in starts if cid == "concept 01") + 0.01
        assert not [cid for cid, t in starts if t >= quota_at]
        assert sum(processor.note_service.calls.values()) <= 3
        assert "concept 01" not in meta["note_failures"]
        # a later export can start once the quota is back
        assert harness.hold.token is None

    def test_spent_quota_wakes_notes_waiting_out_a_pause(self, harness):
        concepts = ["a", "b"]
        processor, project, *_ = harness(
            concepts,
            {"a": [lambda: gemini_429(retry_delay="30s")], "b": gemini_daily_429},
            delay=0.01,
        )

        start = time.perf_counter()
        result = asyncio.run(processor.process())

        assert result["export_status"] == "failed"
        assert time.perf_counter() - start < 5
        assert processor.note_service.calls == {"a": 1, "b": 1}
        assert harness.hold.token is None

    def test_spent_quota_during_retrieval_fails_without_queue_retry(self, harness):
        processor, project, *_ = harness(["a"], {})
        processor.retry_pending = True

        def prepare(project_id, concept_ids):
            raise wrapped(gemini_daily_429())

        processor.note_service.prepare_contexts = prepare
        result = asyncio.run(processor.process())

        assert result["export_status"] == "failed"
        assert export_meta(project)["error"] == DAILY_QUOTA_MESSAGE
        assert export_meta(project)["retrying"] is False

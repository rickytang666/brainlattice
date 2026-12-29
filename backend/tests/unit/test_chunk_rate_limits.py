"""a per-minute 429 during extraction is waited out instead of losing the chunk; every wait is bounded."""

import asyncio
import json

import httpx2
import pytest
from pydantic_ai.exceptions import ModelAPIError, ModelHTTPError
from pydantic_ai.providers.google import GoogleProvider
from test_rate_limits import gemini_429

from core.errors import describe_error, is_transient
from core.llm_key import LLMKey
from services.llm import chunk_extractor, model_resolver
from services.llm.chunk_extractor import ChunkExtractor

GRAPH = json.dumps({"nodes": [{"id": "stroma"}]})


class Clock:
    """time that only moves when something sleeps"""

    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def monotonic(self):
        return self.now

    async def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


@pytest.fixture
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(chunk_extractor.time, "monotonic", clock.monotonic)
    monkeypatch.setattr(chunk_extractor.asyncio, "sleep", clock.sleep)
    return clock


def ok():
    part = {"content": {"role": "model", "parts": [{"text": GRAPH}]}, "finishReason": "STOP"}
    return httpx2.Response(200, json={"candidates": [part]})


def limited(**kwargs):
    return httpx2.Response(429, json=gemini_429(**kwargs).details)


def dropped():
    return httpx2.RemoteProtocolError("server disconnected")


def extract(monkeypatch, replies):
    """one chunk through the real gemini client; the last reply repeats. returns the outcome and the request count"""
    calls = []

    def handle(request):
        reply = replies[min(len(calls), len(replies) - 1)]()
        calls.append(request)
        if isinstance(reply, Exception):
            raise reply
        return reply

    async def run():
        client = httpx2.AsyncClient(transport=httpx2.MockTransport(handle), timeout=60)
        monkeypatch.setattr(
            model_resolver, "_provider", lambda name, key: GoogleProvider(api_key=key, http_client=client)
        )
        try:
            return await ChunkExtractor(LLMKey("gemini", "k")).extract_from_chunk("text")
        except ModelAPIError as e:
            return e

    return asyncio.run(run()), len(calls)


def test_waits_as_long_as_gemini_asks_without_using_attempts(monkeypatch, clock):
    outcome, calls = extract(monkeypatch, [lambda: limited(retry_delay="41s")] * 5 + [ok])
    assert [n.id for n in outcome.nodes] == ["stroma"]
    assert calls == 6
    assert clock.sleeps == [41.0] * 5


@pytest.mark.parametrize("asked,waited", [("0s", 1.0), ("300s", 60.0)])
def test_wait_is_clamped(monkeypatch, clock, asked, waited):
    outcome, _ = extract(monkeypatch, [lambda: limited(retry_delay=asked), ok])
    assert outcome.nodes
    assert clock.sleeps == [waited]


def test_a_limit_that_never_clears_stops_inside_the_budget(monkeypatch, clock):
    outcome, _ = extract(monkeypatch, [lambda: limited(retry_delay="60s")])
    assert isinstance(outcome, ModelHTTPError)
    assert is_transient(outcome)
    assert clock.now <= chunk_extractor.RATE_LIMIT_BUDGET_SECONDS


def test_spent_daily_quota_stops_at_once(monkeypatch, clock):
    daily = "GenerateRequestsPerDayPerProjectPerModel-FreeTier"
    outcome, calls = extract(monkeypatch, [lambda: limited(quota_id=daily)])
    assert "daily quota" in describe_error(outcome)
    assert (calls, clock.sleeps) == (1, [])


def test_dropped_connection_is_retried_then_reported_as_transient(monkeypatch, clock):
    outcome, calls = extract(monkeypatch, [dropped])
    assert isinstance(outcome, ModelAPIError)
    assert is_transient(outcome)
    assert describe_error(outcome) == "Connection error"
    assert (calls, clock.sleeps) == (3, [1.0, 2.0])

import asyncio
import types

import httpx2
import pytest
from pydantic_ai.exceptions import ModelHTTPError
from tenacity import wait_none

from services.llm import concept_validator
from services.llm.concept_validator import ConceptValidator

HANGS = object()
CONCEPTS = ["Integral", "November 1859"]


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    monkeypatch.setattr(ConceptValidator._call_model.retry, "wait", wait_none())


def check(*replies):
    """runs the check against an ai that gives these replies in order, and counts its calls"""
    calls = []

    async def run(prompt):
        reply = replies[len(calls)]
        calls.append(prompt)
        if isinstance(reply, Exception):
            raise reply
        if reply is HANGS:
            await asyncio.sleep(60)
        return types.SimpleNamespace(output=reply)

    validator = object.__new__(ConceptValidator)
    validator._agent = types.SimpleNamespace(run=run)
    validator.prompts = types.SimpleNamespace(render=lambda *args, **kwargs: "prompt")
    return asyncio.run(validator.get_invalid_concepts(CONCEPTS)), len(calls)


@pytest.mark.parametrize("first", [TimeoutError(), "sorry, here is the list"])
def test_a_failed_or_unreadable_reply_is_tried_again(first):
    assert check(first, '["november 1859"]') == ({"November 1859"}, 2)


def test_nothing_is_removed_when_every_try_fails():
    assert check(*[TimeoutError()] * 3) == (set(), 3)


def test_an_empty_list_is_an_answer_not_a_failure():
    assert check("[]") == (set(), 1)


@pytest.mark.parametrize(
    "reply",
    [
        ValueError("bad request"),
        ModelHTTPError(401, "some-model"),
        TypeError("'NoneType' object is not iterable"),
        AttributeError("'str' object has no attribute 'type'"),
        "[" * 100_000,
    ],
    ids=["bad request", "refused key", "type error", "attribute error", "endless nesting"],
)
def test_a_permanent_error_is_not_tried_again(reply):
    assert check(reply) == (set(), 1)


def test_nothing_is_removed_when_the_connection_keeps_dropping():
    assert check(*[httpx2.RemoteProtocolError("server disconnected")] * 3) == (set(), 3)


def test_a_hung_provider_cannot_hold_up_the_document(monkeypatch):
    monkeypatch.setattr(concept_validator, "TIME_LIMIT_SECONDS", 0.05)
    assert check(HANGS) == (set(), 1)


def test_a_bug_in_matching_the_reply_is_not_hidden(monkeypatch):
    async def not_a_list(self, prompt):
        return 5

    monkeypatch.setattr(ConceptValidator, "_call_model", not_a_list)
    with pytest.raises(TypeError):
        check()

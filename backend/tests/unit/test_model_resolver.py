"""model ids are `provider:model` strings in one module, and every llm service gets its model from them."""

import asyncio
import json

import httpx2
import pytest
from pydantic_ai.exceptions import ModelHTTPError, UnexpectedModelBehavior
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.models.anthropic import AnthropicModel
from pydantic_ai.models.google import GoogleModel
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIResponsesModel
from pydantic_ai.models.openrouter import OpenRouterModel
from pydantic_ai.providers.anthropic import AnthropicProvider
from pydantic_ai.providers.google import GoogleProvider
from pydantic_ai.providers.openai import OpenAIProvider
from pydantic_ai.providers.openrouter import OpenRouterProvider

from core.llm_key import PROVIDERS, LLMKey
from services.llm import model_resolver
from services.llm.chunk_extractor import ChunkExtractor
from services.llm.concept_validator import ConceptValidator
from services.llm.model_resolver import resolve_model, text_agent
from services.llm.note_service import NodeNoteService
from services.llm.orphan_link_service import OrphanLinkService
from services.llm.seed_extractor import SeedExtractor


def api_key(model):
    client = model.client
    return getattr(client, "api_key", None) or client._api_client.api_key


@pytest.mark.parametrize(
    "model_id,model_class,name",
    [
        ("anthropic:claude-sonnet-4-5", AnthropicModel, "claude-sonnet-4-5"),
        ("openai:gpt-4o-mini", OpenAIResponsesModel, "gpt-4o-mini"),
        ("openai-chat:gpt-4o-mini", OpenAIChatModel, "gpt-4o-mini"),
        ("openrouter:google/gemma-3-27b-it", OpenRouterModel, "google/gemma-3-27b-it"),
        ("google:gemini-2.5-flash-lite", GoogleModel, "gemini-2.5-flash-lite"),
    ],
)
def test_each_provider_resolves_with_the_callers_key(model_id, model_class, name):
    model = resolve_model(model_id, "user-key")
    assert type(model) is model_class
    assert model.model_name == name
    assert api_key(model) == "user-key"


@pytest.mark.parametrize("key", ["", None])
def test_missing_key_never_falls_back_to_the_server_env(monkeypatch, key):
    monkeypatch.setenv("OPENROUTER_API_KEY", "server-key")
    with pytest.raises(ValueError):
        resolve_model("openrouter:google/gemma-3-27b-it", key)


@pytest.mark.parametrize("model_id", ["groq:llama-3.1-8b", "bedrock:claude"])
def test_unsupported_provider_is_rejected(model_id):
    with pytest.raises(ValueError, match="unsupported model provider"):
        resolve_model(model_id, "k")


@pytest.mark.parametrize(
    "provider,system,name",
    [
        ("anthropic", "anthropic", "claude-haiku-5-5"),
        ("openai", "openai", "gpt-6-luna"),
        ("gemini", "google", "gemini-3.5-flash-lite"),
        ("openrouter", "openrouter", "meta/muse-ember-1.1"),
    ],
)
@pytest.mark.parametrize(
    "service", [SeedExtractor, ChunkExtractor, ConceptValidator, OrphanLinkService, NodeNoteService]
)
def test_every_step_runs_on_the_callers_provider_and_key(service, provider, system, name):
    built = service(LLMKey(provider, "user-key"))
    agent = built.agent if service is NodeNoteService else built._agent
    assert (agent.model.system, agent.model.model_name) == (system, name)
    assert api_key(agent.model) == "user-key"


def test_every_provider_has_a_default_model():
    assert set(model_resolver.DEFAULT_MODELS) == set(PROVIDERS)


def sent_body(monkeypatch, llm):
    """the json body text_agent sends for this key, answered by a fake transport"""
    bodies = []

    def handle(request):
        bodies.append(json.loads(request.content))
        return httpx2.Response(400, json={"error": {"message": "stop here"}})

    classes = {
        "anthropic": AnthropicProvider,
        "google": GoogleProvider,
        "openai": OpenAIProvider,
        "openrouter": OpenRouterProvider,
    }
    client = httpx2.AsyncClient(transport=httpx2.MockTransport(handle), timeout=60)
    monkeypatch.setattr(model_resolver, "_provider", lambda name, key: classes[name](api_key=key, http_client=client))
    with pytest.raises(ModelHTTPError):
        asyncio.run(text_agent(llm).run("prompt"))
    return bodies[0]


@pytest.mark.parametrize(
    "provider,thinking_field,off",
    [
        ("anthropic", ("thinking",), {"type": "disabled"}),
        ("openai", ("reasoning", "effort"), "none"),
        ("gemini", ("generationConfig", "thinkingConfig", "thinking_level"), "MINIMAL"),
        # meta/muse-ember-1.1 can't stop thinking, and openrouter rejects "none" for it
        ("openrouter", ("reasoning",), {"effort": "minimal"}),
    ],
)
def test_requests_ask_for_the_least_thinking_the_model_allows(monkeypatch, provider, thinking_field, off):
    body = sent_body(monkeypatch, LLMKey(provider, "k"))
    assert "temperature" not in str(body)
    for part in thinking_field:
        body = body[part]
    assert body == off


def test_empty_reply_is_one_call_not_a_retry_with_an_extra_prompt(monkeypatch):
    calls = []

    def empty_reply(messages, info):
        calls.append(messages)
        return ModelResponse(parts=[TextPart("")])

    monkeypatch.setattr(model_resolver, "resolve_model", lambda model_id, api_key: FunctionModel(empty_reply))
    with pytest.raises(UnexpectedModelBehavior):
        asyncio.run(text_agent(LLMKey("openrouter", "k")).run("prompt"))
    assert len(calls) == 1

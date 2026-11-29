"""model ids are `provider:model` strings in one module, and every llm service gets its model from them."""
import asyncio

import pytest
from pydantic_ai.exceptions import UnexpectedModelBehavior
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.models.anthropic import AnthropicModel
from pydantic_ai.models.google import GoogleModel
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIResponsesModel
from pydantic_ai.models.openrouter import OpenRouterModel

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
    "make_service,model_id",
    [
        (lambda: SeedExtractor(openrouter_key="k")._agent, model_resolver.SEED_EXTRACTION_MODEL),
        (lambda: ChunkExtractor(openrouter_key="k")._agent, model_resolver.CHUNK_EXTRACTION_MODEL),
        (lambda: ConceptValidator(openrouter_key="k")._agent, model_resolver.CONCEPT_VALIDATION_MODEL),
        (lambda: OrphanLinkService(openrouter_key="k")._agent, model_resolver.ORPHAN_LINK_MODEL),
        (lambda: NodeNoteService(gemini_key="k").agent, model_resolver.NOTE_MODEL),
    ],
)
def test_services_use_the_resolver_model_ids(make_service, model_id):
    agent = make_service()
    provider, name = model_id.split(":", 1)
    assert agent.model.system == provider
    assert agent.model.model_name == name
    assert agent.model_settings == {"temperature": 0.0}


def test_empty_reply_is_one_call_not_a_retry_with_an_extra_prompt(monkeypatch):
    calls = []

    def empty_reply(messages, info):
        calls.append(messages)
        return ModelResponse(parts=[TextPart("")])

    monkeypatch.setattr(model_resolver, "resolve_model", lambda model_id, api_key: FunctionModel(empty_reply))
    with pytest.raises(UnexpectedModelBehavior):
        asyncio.run(text_agent("openrouter:test/model", "k").run("prompt"))
    assert len(calls) == 1

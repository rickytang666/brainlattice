"""every llm model id lives here as a pydantic ai `provider:model` string; resolve_model turns one into a client"""
from pydantic_ai import Agent
from pydantic_ai.models import Model, infer_model
from pydantic_ai.providers import Provider
from pydantic_ai.settings import ModelSettings

SEED_EXTRACTION_MODEL = "openrouter:meta-llama/llama-3.1-8b-instruct"
CHUNK_EXTRACTION_MODEL = "openrouter:google/gemma-3-27b-it"
CONCEPT_VALIDATION_MODEL = "openrouter:meta-llama/llama-4-scout"
ORPHAN_LINK_MODEL = "openrouter:meta-llama/llama-3.1-8b-instruct"
NOTE_MODEL = "google:gemini-2.5-flash-lite"

# "openai-chat:" pins chat completions; bare "openai:" means the responses api in pydantic ai 2.x
SUPPORTED_PROVIDERS = ("anthropic", "google", "openai-chat", "openrouter")


def _provider(name: str, api_key: str) -> Provider:
    if name == "anthropic":
        from pydantic_ai.providers.anthropic import AnthropicProvider

        return AnthropicProvider(api_key=api_key)
    if name == "google":
        from pydantic_ai.providers.google import GoogleProvider

        return GoogleProvider(api_key=api_key)
    if name == "openai-chat":
        from pydantic_ai.providers.openai import OpenAIProvider

        return OpenAIProvider(api_key=api_key)
    if name == "openrouter":
        from pydantic_ai.providers.openrouter import OpenRouterProvider

        return OpenRouterProvider(api_key=api_key)
    raise ValueError(f"unsupported model provider '{name}', expected one of {', '.join(SUPPORTED_PROVIDERS)}")


def resolve_model(model_id: str, api_key: str) -> Model:
    """the pydantic ai model for a `provider:model` id, authenticated with the caller's key"""
    # providers fall back to server env keys when given none, which would bill us instead of the user
    if not api_key:
        raise ValueError(f"an api key is required for {model_id}")
    return infer_model(model_id, provider_factory=lambda name: _provider(name, api_key))


def text_agent(model_id: str, api_key: str) -> Agent[None, str]:
    """a plain prompt-in, text-out agent; callers parse the text themselves"""
    # retries=0: an empty reply would otherwise trigger a second billed call with an extra "return text" message
    return Agent(resolve_model(model_id, api_key), model_settings=ModelSettings(temperature=0.0), retries=0)

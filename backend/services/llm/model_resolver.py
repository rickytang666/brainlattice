"""every llm model id lives here as a pydantic ai `provider:model` string; resolve_model turns one into a client"""

from dataclasses import dataclass

from pydantic_ai import Agent
from pydantic_ai.models import Model, infer_model
from pydantic_ai.models.openrouter import OpenRouterModelSettings
from pydantic_ai.providers import Provider
from pydantic_ai.settings import ModelSettings

from core.llm_key import LLMKey


@dataclass(frozen=True)
class DefaultModel:
    model_id: str
    settings: ModelSettings


# these models think by default, which is slower and billed as output; no temperature, since not all accept one
_NO_THINKING = ModelSettings(thinking=False)

# every llm step uses its provider's one model
DEFAULT_MODELS = {
    "anthropic": DefaultModel("anthropic:claude-haiku-5-5", _NO_THINKING),
    "openai": DefaultModel("openai:gpt-6-luna", _NO_THINKING),
    "gemini": DefaultModel("google:gemini-3.5-flash-lite", _NO_THINKING),
    # this one can't stop thinking: thinking=False sends effort "none", which openrouter rejects for it
    "openrouter": DefaultModel(
        "openrouter:meta/muse-ember-1.1", OpenRouterModelSettings(openrouter_reasoning={"effort": "minimal"})
    ),
}

# "openai:" is the responses api; "openai-chat:" is chat completions
SUPPORTED_PROVIDERS = ("anthropic", "google", "openai", "openai-chat", "openrouter")


def _provider(name: str, api_key: str) -> Provider:
    if name == "anthropic":
        from pydantic_ai.providers.anthropic import AnthropicProvider

        return AnthropicProvider(api_key=api_key)
    if name == "google":
        from pydantic_ai.providers.google import GoogleProvider

        return GoogleProvider(api_key=api_key)
    if name in ("openai", "openai-chat"):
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


def text_agent(llm: LLMKey) -> Agent[None, str]:
    """a plain prompt-in, text-out agent; callers parse the text themselves"""
    default = DEFAULT_MODELS[llm.provider]
    # retries=0: an empty reply would otherwise trigger a second billed call with an extra "return text" message
    return Agent(resolve_model(default.model_id, llm.api_key), model_settings=default.settings, retries=0)

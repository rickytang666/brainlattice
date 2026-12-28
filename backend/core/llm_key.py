"""the one ai provider and api key a request brings; every llm step of the job uses them."""

from dataclasses import dataclass, field
from typing import Dict, Optional

from core.errors import MISSING_KEY_MESSAGE, UserFacingError

# the names clients send in X-LLM-Provider
PROVIDERS = {"anthropic": "Anthropic", "openai": "OpenAI", "gemini": "Gemini", "openrouter": "OpenRouter"}


@dataclass(frozen=True)
class LLMKey:
    provider: str
    # kept out of repr so a logged context or traceback can't leak it
    api_key: str = field(repr=False)

    def payload_fields(self) -> Dict[str, str]:
        """the queue payload form, which read_llm_key turns back into an LLMKey"""
        return {"llm_provider": self.provider, "llm_api_key": self.api_key}


def read_llm_key(provider: Optional[str], api_key: Optional[str]) -> Optional[LLMKey]:
    """the caller's key, or None without one"""
    provider = (provider or "").strip().lower()
    api_key = (api_key or "").strip()
    if provider and provider not in PROVIDERS:
        raise UserFacingError(f"Unknown AI provider. Expected one of: {', '.join(PROVIDERS)}")
    if not api_key:
        return None
    if not provider:
        raise UserFacingError(f"An AI provider is required with the API key. Expected one of: {', '.join(PROVIDERS)}")
    return LLMKey(provider, api_key)


def require_llm_key(llm: Optional[LLMKey]) -> LLMKey:
    if llm is None:
        raise UserFacingError(MISSING_KEY_MESSAGE)
    return llm

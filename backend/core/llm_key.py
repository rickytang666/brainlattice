"""the one ai provider and api key a request brings; every llm step of the job uses them."""
from dataclasses import dataclass, field
from typing import Dict, Optional

from core.errors import UserFacingError

# the names clients send in X-LLM-Provider
PROVIDERS = ("anthropic", "openai", "gemini", "openrouter")


@dataclass(frozen=True)
class LLMKey:
    provider: str
    # kept out of repr so a logged context or traceback can't leak it
    api_key: str = field(repr=False)

    def payload_fields(self) -> Dict[str, str]:
        """the queue payload form, which read_llm_key turns back into an LLMKey"""
        return {"llm_provider": self.provider, "llm_api_key": self.api_key}


def read_llm_key(
    provider: Optional[str],
    api_key: Optional[str],
    gemini_key: Optional[str] = None,
    openrouter_key: Optional[str] = None,
) -> Optional[LLMKey]:
    """the caller's key, or None without one; old clients and queued tasks still send one key per provider"""
    provider = (provider or "").strip().lower()
    api_key = (api_key or "").strip()
    if provider and provider not in PROVIDERS:
        raise UserFacingError(f"unknown ai provider. expected one of: {', '.join(PROVIDERS)}")
    if api_key:
        if not provider:
            raise UserFacingError(f"an ai provider is required with the api key. expected one of: {', '.join(PROVIDERS)}")
        return LLMKey(provider, api_key)

    if openrouter_key:
        return LLMKey("openrouter", openrouter_key)
    if gemini_key:
        return LLMKey("gemini", gemini_key)
    return None


def require_llm_key(llm: Optional[LLMKey]) -> LLMKey:
    if llm is None:
        raise UserFacingError("an ai provider api key is required. add one in your settings.")
    return llm

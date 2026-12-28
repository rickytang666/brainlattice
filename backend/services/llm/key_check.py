"""asks a provider whether it accepts a key, without generating (or billing) any text."""

import logging
from typing import Dict, FrozenSet, Optional, Tuple

import httpx

from core.errors import UserFacingError
from core.llm_key import PROVIDERS, LLMKey, require_llm_key

logger = logging.getLogger(__name__)

CHECK_TIMEOUT_SECONDS = 5.0

# per provider: url, and the statuses that mean the key itself is bad.
# a 403 from openai or anthropic can be a restricted key that may not list models but can still generate.
# openrouter's model list is public, so only its key endpoint proves anything.
_CHECKS: Dict[str, Tuple[str, FrozenSet[int]]] = {
    "anthropic": ("https://api.anthropic.com/v1/models", frozenset({401})),
    "openai": ("https://api.openai.com/v1/models", frozenset({401})),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/models", frozenset({400, 401, 403})),
    "openrouter": ("https://openrouter.ai/api/v1/key", frozenset({401})),
}


def _auth_headers(llm: LLMKey) -> Dict[str, str]:
    if llm.provider == "anthropic":
        return {"x-api-key": llm.api_key, "anthropic-version": "2023-06-01"}
    if llm.provider == "gemini":
        return {"x-goog-api-key": llm.api_key}
    return {"Authorization": f"Bearer {llm.api_key}"}


def _lacks_a_permission(response: httpx.Response) -> bool:
    # reports disagree on whether openai answers 401 or 403 when a restricted key may not list models
    return "missing scopes" in response.text.lower()


async def check_llm_key(llm: Optional[LLMKey]) -> LLMKey:
    """the key, unless it is missing or its provider rejects it; an unreachable provider doesn't block the caller"""
    llm = require_llm_key(llm)
    url, rejected_statuses = _CHECKS[llm.provider]
    # a header can't carry other characters, so such a key was never valid
    rejected = not llm.api_key.isascii()
    if not rejected:
        try:
            async with httpx.AsyncClient(timeout=CHECK_TIMEOUT_SECONDS) as client:
                response = await client.get(url, headers=_auth_headers(llm))
        except httpx.HTTPError as e:
            logger.warning(f"could not check the {llm.provider} key: {type(e).__name__}")
            return llm
        rejected = response.status_code in rejected_statuses and not _lacks_a_permission(response)
        if not rejected and not response.is_success:
            logger.warning(f"inconclusive {llm.provider} key check: http {response.status_code}")
    if rejected:
        raise UserFacingError(
            f"{PROVIDERS[llm.provider]} rejected this API key. Check the key and the provider you picked."
        )
    return llm

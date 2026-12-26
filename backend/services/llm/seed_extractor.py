"""
SeedExtractor: extract canonical concept IDs from document headers.
"""
import json
import logging
from typing import List

from tenacity import retry, wait_exponential, stop_after_attempt

from core.errors import describe_error
from core.llm_key import LLMKey
from services.llm.model_resolver import text_agent
from services.llm.prompt_service import get_prompt_service
from services.llm.utils import strip_code_fence

logger = logging.getLogger(__name__)


class SeedExtractor:
    """
    extracts a canonical concept id list from document headers (h1/h2/h3).
    """

    def __init__(self, llm: LLMKey):
        self._agent = text_agent(llm)
        self.prompts = get_prompt_service()

    async def extract_seed_from_headers(self, header_text: str) -> List[str]:
        """
        convert document headers into canonical concept ids.
        returns a list of strings (e.g. ["calculus", "limit", "derivative"]).
        """
        if not header_text.strip():
            logger.warning("empty header text, returning empty seed")
            return []

        prompt = self.prompts.render(
            "global_seed_header.jinja",
            header_text=header_text.strip(),
        )

        try:
            return await self._call_model(prompt)
        except Exception as e:
            logger.warning(f"seed extraction failed: {describe_error(e)}")
            return []

    @retry(wait=wait_exponential(multiplier=1, max=10), stop=stop_after_attempt(3))
    async def _call_model(self, prompt: str) -> List[str]:
        result = await self._agent.run(prompt)
        raw = result.output.strip()
        return self._parse_json_array(raw)

    def _parse_json_array(self, raw: str) -> List[str]:
        """parse json array from string, handling common wrapper patterns."""
        raw = strip_code_fence(raw)
        arr = json.loads(raw)
        if not isinstance(arr, list):
            return []
        return [str(x).strip() for x in arr if x]

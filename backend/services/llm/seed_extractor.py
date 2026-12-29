import json
import logging

from tenacity import RetryError, retry, stop_after_attempt, wait_exponential

from core.errors import describe_error
from core.llm_key import LLMKey
from services.llm.model_resolver import text_agent
from services.llm.prompt_service import get_prompt_service
from services.llm.utils import stop_if_refused, strip_code_fence

logger = logging.getLogger(__name__)


class SeedExtractor:
    """finds concept names in the document's headings, for every chunk's extraction to reuse"""

    def __init__(self, llm: LLMKey):
        self._agent = text_agent(llm)
        self.prompts = get_prompt_service()

    async def extract_seed_from_headers(self, header_text: str) -> list[str]:
        if not header_text.strip():
            logger.warning("empty header text, returning empty seed")
            return []

        prompt = self.prompts.render(
            "global_seed_header.jinja",
            header_text=header_text.strip(),
        )

        try:
            return await self._call_model(prompt)
        except RetryError as e:
            logger.warning(f"seed extraction failed: {describe_error(e)}")
            return []

    @retry(wait=wait_exponential(multiplier=1, max=10), stop=stop_after_attempt(3) | stop_if_refused)
    async def _call_model(self, prompt: str) -> list[str]:
        result = await self._agent.run(prompt)
        raw = result.output.strip()
        return self._parse_json_array(raw)

    def _parse_json_array(self, raw: str) -> list[str]:
        raw = strip_code_fence(raw)
        arr = json.loads(raw)
        if not isinstance(arr, list):
            return []
        return [str(x).strip() for x in arr if x]

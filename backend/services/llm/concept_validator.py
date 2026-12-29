"""finds concept ids that aren't concepts, such as dates and document metadata, with one llm call per document."""

import asyncio
import json
import logging

from pydantic_ai.exceptions import UnexpectedModelBehavior
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

from core.errors import describe_error, is_transient
from core.llm_key import LLMKey
from services.llm.model_resolver import text_agent
from services.llm.prompt_service import get_prompt_service
from services.llm.utils import strip_code_fence

logger = logging.getLogger(__name__)

# covers every try: one hung provider request can take 10 minutes, and the whole job has 30
TIME_LIMIT_SECONDS = 300


def _is_worth_retrying(error: BaseException) -> bool:
    return is_transient(error) or isinstance(error, (json.JSONDecodeError, UnexpectedModelBehavior))


class ConceptValidator:
    def __init__(self, llm: LLMKey):
        self._agent = text_agent(llm)
        self.prompts = get_prompt_service()

    async def get_invalid_concepts(self, concept_ids: list[str]) -> set[str]:
        if not concept_ids:
            return set()

        concept_list = sorted(set(concept_ids))
        prompt = self.prompts.render(
            "concept_validation.jinja",
            concept_list=concept_list,
        )

        try:
            async with asyncio.timeout(TIME_LIMIT_SECONDS):
                invalid = await self._call_model(prompt)
        except Exception as e:  # noqa: BLE001 (AI libraries leak errors of their own, which would fail the document over an optional check)
            logger.warning(f"concept validation failed: {describe_error(e)}")
            return set()

        # the reply can change an id's casing or name one that wasn't asked about
        id_lower_to_orig = {c.lower(): c for c in concept_ids}
        result = set()
        for x in invalid:
            orig = id_lower_to_orig.get(str(x).strip().lower())
            if orig:
                result.add(orig)

        if result:
            logger.info(f"validator flagged {len(result)} invalid concepts")
        return result

    @retry(
        wait=wait_exponential(multiplier=1, max=10),
        stop=stop_after_attempt(3),
        retry=retry_if_exception(_is_worth_retrying),
    )
    async def _call_model(self, prompt: str) -> list[str]:
        result = await self._agent.run(prompt)
        return self._parse_json_array(result.output)

    def _parse_json_array(self, raw: str) -> list[str]:
        arr = json.loads(strip_code_fence(raw))
        if not isinstance(arr, list):
            return []
        return [str(x).strip() for x in arr if x]

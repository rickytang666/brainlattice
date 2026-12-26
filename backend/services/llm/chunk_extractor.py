"""
chunkextractor: extract graphdata (nodes/edges) from a text chunk.
per-chunk extraction with seed list for cross-chunk linking.
"""
import asyncio
import json
import logging
import time
from typing import List, Optional

from pydantic import ValidationError
from schemas.graph import GraphData
from core.errors import UserFacingError, rate_limit
from core.llm_key import LLMKey
from services.llm.model_resolver import text_agent
from services.llm.prompt_service import get_prompt_service
from services.llm.utils import strip_code_fence

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 3
# no rate-limit wait ends after this, so a job stays well inside cloud tasks' 1800s deadline and isn't redelivered
RATE_LIMIT_BUDGET_SECONDS = 600.0
# pause when the provider gives no retry-after
RATE_LIMIT_DEFAULT_PAUSE_SECONDS = 15.0
# a reset time already in the past reads as 0, which would retry in a tight loop
RATE_LIMIT_MIN_PAUSE_SECONDS = 1.0
# per-minute limits clear within a minute
RATE_LIMIT_MAX_PAUSE_SECONDS = 60.0


class ExtractionParseError(UserFacingError):
    """the model answered, but not with a graph we can read"""

    def __init__(self):
        super().__init__("the ai model's reply couldn't be read. try again.")


class ChunkExtractor:
    """
    extracts raw nodes/edges from a text chunk. uses seed list for cross-chunk link consistency.
    """

    def __init__(self, llm: LLMKey):
        self._agent = text_agent(llm)
        self.prompts = get_prompt_service()
        self._rate_limit_deadline = time.monotonic() + RATE_LIMIT_BUDGET_SECONDS

    async def extract_from_chunk(
        self,
        chunk_text: str,
        seed_list: Optional[List[str]] = None,
    ) -> GraphData:
        """
        extract nodes from a single chunk. returns graphdata.
        """
        if not chunk_text.strip():
            return GraphData(nodes=[])

        prompt = self.prompts.render(
            "chunk_extraction.jinja",
            chunk_text=chunk_text.strip(),
            seed_list=seed_list or [],
        )

        # failures propagate so the caller can count them instead of reading them as empty chunks
        raw = await self._call_model(prompt)
        return self._parse_graph_data(raw)

    async def _call_model(self, prompt: str) -> str:
        failures = 0
        while True:
            try:
                result = await self._agent.run(prompt)
                return result.output.strip()
            except Exception as e:
                limit = rate_limit(e)
                if limit is None:
                    failures += 1
                    if failures >= MAX_ATTEMPTS:
                        raise
                    pause = 2.0 ** (failures - 1)
                elif limit.exhausted:
                    raise
                else:
                    # waiting out a per-minute limit is not a failed attempt
                    pause = RATE_LIMIT_DEFAULT_PAUSE_SECONDS if limit.retry_after is None else limit.retry_after
                    pause = min(max(pause, RATE_LIMIT_MIN_PAUSE_SECONDS), RATE_LIMIT_MAX_PAUSE_SECONDS)
                    if time.monotonic() + pause > self._rate_limit_deadline:
                        raise
                    logger.warning(f"rate limited during chunk extraction; retrying in {pause:.1f}s")
            await asyncio.sleep(pause)

    def _parse_graph_data(self, raw: str) -> GraphData:
        """parse json to graphdata, handling common wrapper patterns."""
        raw = strip_code_fence(raw)
        try:
            data = json.loads(raw)
            if isinstance(data, dict) and "nodes" in data:
                return GraphData(**data)
            if isinstance(data, list):
                return GraphData(nodes=data)
        except (json.JSONDecodeError, TypeError, ValidationError) as e:
            logger.warning(f"unparseable chunk extraction response: {type(e).__name__}")
            # the cause quotes the reply, which can hold pdf text, so it stays out of the traceback
            raise ExtractionParseError() from None
        logger.warning(f"unexpected chunk extraction shape: {type(data).__name__}")
        raise ExtractionParseError()

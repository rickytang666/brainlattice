import json
import logging

from tenacity import RetryError, retry, stop_after_attempt, wait_exponential

from core.errors import describe_error, is_refusal
from core.llm_key import LLMKey
from schemas.graph import GraphData
from services.llm.model_resolver import text_agent
from services.llm.prompt_service import get_prompt_service
from services.llm.utils import stop_if_refused, strip_code_fence

logger = logging.getLogger(__name__)


class OrphanLinkService:
    """asks the llm to link concepts that have no links at all; it sees only concept names, no pdf text"""

    MAX_LINKS_PER_DIRECTION = 5

    def __init__(self, llm: LLMKey):
        self._agent = text_agent(llm)
        self.prompts = get_prompt_service()

    async def fix_degree_zero_nodes(self, graph_data: GraphData) -> GraphData:
        """adds the links to `graph_data` itself, and returns it"""
        node_map = {n.id: n for n in graph_data.nodes}
        canonical_ids: set[str] = set(node_map.keys())
        canonical_list = sorted(canonical_ids)

        orphans = [n for n in graph_data.nodes if not n.outbound_links and not n.inbound_links]

        if not orphans:
            logger.info("no degree-0 nodes to fix.")
            return graph_data

        logger.info(f"fixing {len(orphans)} degree-0 nodes via orphan link completion...")

        id_lower_to_canonical = {c.lower(): c for c in canonical_ids}

        for node in orphans:
            try:
                result = await self._suggest_links(
                    concept_id=node.id,
                    canonical_list=canonical_list,
                )

                outbound_valid = self._filter_valid(
                    result.get("outbound", []),
                    id_lower_to_canonical,
                    node.id,
                )
                inbound_valid = self._filter_valid(
                    result.get("inbound", []),
                    id_lower_to_canonical,
                    node.id,
                )

                for target_id in outbound_valid[: self.MAX_LINKS_PER_DIRECTION]:
                    if target_id not in node.outbound_links:
                        node.outbound_links.append(target_id)
                    target_node = node_map.get(target_id)
                    if target_node and node.id not in target_node.inbound_links:
                        target_node.inbound_links.append(node.id)

                for source_id in inbound_valid[: self.MAX_LINKS_PER_DIRECTION]:
                    if source_id not in node.inbound_links:
                        node.inbound_links.append(source_id)
                    source_node = node_map.get(source_id)
                    if source_node and node.id not in source_node.outbound_links:
                        source_node.outbound_links.append(node.id)

                if outbound_valid or inbound_valid:
                    logger.info(
                        f"orphan '{node.id}' linked: {len(outbound_valid)} outbound, {len(inbound_valid)} inbound"
                    )

            except RetryError as e:
                logger.warning(f"orphan link completion failed for {node.id}: {describe_error(e)}")
                if is_refusal(e):
                    break

        return graph_data

    def _filter_valid(
        self,
        ids: list[str],
        id_lower_to_canonical: dict[str, str],
        exclude_id: str,
    ) -> list[str]:
        valid = []
        seen = set()
        for rid in ids:
            if not rid:
                continue
            canonical = id_lower_to_canonical.get(str(rid).strip().lower())
            if canonical and canonical != exclude_id and canonical not in seen:
                valid.append(canonical)
                seen.add(canonical)
        return valid

    @retry(wait=wait_exponential(multiplier=1, max=10), stop=stop_after_attempt(3) | stop_if_refused)
    async def _suggest_links(
        self,
        concept_id: str,
        canonical_list: list[str],
    ) -> dict[str, list[str]]:
        prompt = self.prompts.render(
            "orphan_link_completion.jinja",
            concept_id=concept_id,
            canonical_list=canonical_list,
        )

        result = await self._agent.run(prompt)
        return self._parse_structured(result.output)

    def _parse_structured(self, raw: str) -> dict[str, list[str]]:
        try:
            obj = json.loads(strip_code_fence(raw))
            if not isinstance(obj, dict):
                return {"outbound": [], "inbound": []}
            outbound = obj.get("outbound", [])
            inbound = obj.get("inbound", [])
            return {
                "outbound": [str(x).strip().lower() for x in outbound if x],
                "inbound": [str(x).strip().lower() for x in inbound if x],
            }
        except json.JSONDecodeError:
            return {"outbound": [], "inbound": []}

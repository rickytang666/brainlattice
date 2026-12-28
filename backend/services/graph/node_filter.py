import re
import logging
from typing import Set

from schemas.graph import GraphData, GraphNode

logger = logging.getLogger(__name__)

# such as "november 1859"
DATE_PATTERN = re.compile(
    r"^(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{4}$",
    re.IGNORECASE,
)


def get_date_like_ids(graph_data: GraphData) -> Set[str]:
    invalid = set()
    for node in graph_data.nodes:
        if DATE_PATTERN.match(node.id.strip()):
            invalid.add(node.id)
    return invalid


def filter_invalid_nodes(graph_data: GraphData, invalid_ids: Set[str]) -> GraphData:
    """drops these nodes and every link to them, ignoring casing, and leaves `graph_data` unchanged"""
    if not invalid_ids:
        return graph_data

    invalid_lower = {i.lower() for i in invalid_ids}
    node_map = {n.id: n for n in graph_data.nodes if n.id.lower() not in invalid_lower}

    new_nodes = []
    for node in node_map.values():
        outbound = [t for t in node.outbound_links if t.lower() not in invalid_lower]
        inbound = [s for s in node.inbound_links if s.lower() not in invalid_lower]
        new_nodes.append(
            GraphNode(
                id=node.id,
                aliases=node.aliases,
                outbound_links=outbound,
                inbound_links=inbound,
            )
        )

    logger.info(f"filtered {len(invalid_ids)} invalid nodes")
    return GraphData(nodes=new_nodes)

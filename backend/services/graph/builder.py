from collections import Counter
from typing import List, Dict, Set
from schemas.graph import GraphData, GraphNode
from services.graph.resolver import EntityResolver

def unify_casing(nodes: List[GraphNode]) -> List[GraphNode]:
    """chunks are extracted separately, so one concept can arrive as "Binary search" and "binary search"; the most used wins"""
    spelling: Dict[str, str] = {}
    for node_id, _ in Counter(n.id for n in nodes).most_common():
        spelling.setdefault(node_id.lower(), node_id)

    def unify(names: List[str]) -> List[str]:
        return [spelling.get(name.lower(), name) for name in names]

    return [
        n.model_copy(update={
            "id": spelling[n.id.lower()],
            "outbound_links": unify(n.outbound_links),
            "inbound_links": unify(n.inbound_links),
        })
        for n in nodes
    ]


class GraphBuilder:
    """
    merges raw graph occurrences into consolidated conceptual network
    computes bidirectional dependencies (inbound/outbound links)
    """

    def __init__(self, resolver: EntityResolver = None):
        self.resolver = resolver or EntityResolver()

    def build(self, extracted_graphs: List[GraphData]) -> GraphData:
        """merges multiple extracted graphs into one deduplicated result"""
        raw_nodes = []
        for g in extracted_graphs:
            raw_nodes.extend(g.nodes)
        raw_nodes = unify_casing(raw_nodes)

        # resolve entity mapping (original_id -> canonical_id)
        id_map = self.resolver.get_id_map(raw_nodes)
        valid_canonical_ids = set(id_map.values())

        # consolidate nodes (only from extracted nodes, no link-target creation)
        final_nodes: Dict[str, GraphNode] = {}

        def get_or_create(node_id: str) -> GraphNode:
            if node_id not in final_nodes:
                final_nodes[node_id] = GraphNode(
                    id=node_id,
                    aliases=[],
                    outbound_links=[],
                    inbound_links=[]
                )
            return final_nodes[node_id]

        for n in raw_nodes:
            canonical = id_map.get(n.id, n.id)
            target = get_or_create(canonical)

            # merge aliases
            all_aliases = set(target.aliases)
            all_aliases.update(n.aliases)
            if n.id != canonical:
                all_aliases.add(n.id)
            target.aliases = list(all_aliases)

            # handle outbound links: map to canonical, drop invalid (target not in graph)
            for raw_link in n.outbound_links:
                remapped_link = id_map.get(raw_link, raw_link)
                if remapped_link not in valid_canonical_ids:
                    continue  # drop invalid link
                if remapped_link != canonical and remapped_link not in target.outbound_links:
                    target.outbound_links.append(remapped_link)

            # handle inbound links (parents): map to canonical, drop invalid
            for raw_parent in n.inbound_links:
                remapped_parent = id_map.get(raw_parent, raw_parent)
                if remapped_parent not in valid_canonical_ids:
                    continue  # drop invalid link
                parent_node = get_or_create(remapped_parent)
                if canonical != remapped_parent and canonical not in parent_node.outbound_links:
                    parent_node.outbound_links.append(canonical)
        
        # re-compute symmetrical inbound_links for all nodes
        for node in final_nodes.values():
            node.inbound_links = [] # reset to rebuild from global state

        for node_id, node in final_nodes.items():
            for target_id in node.outbound_links:
                if target_id in final_nodes:
                    if node_id not in final_nodes[target_id].inbound_links:
                        final_nodes[target_id].inbound_links.append(node_id)
                        
        return GraphData(nodes=list(final_nodes.values()))

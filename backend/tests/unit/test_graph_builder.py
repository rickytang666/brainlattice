from schemas.graph import GraphData, GraphNode
from services.graph.builder import GraphBuilder
from services.graph.resolver import EntityResolver


class FakeEmbedder:
    """puts every distinct name far apart, so nothing merges by meaning"""

    def get_embeddings(self, texts):
        return [[float(i == j) for j in range(len(texts))] for i in range(len(texts))]


def build(*graphs):
    graph = GraphBuilder(EntityResolver(embedder=FakeEmbedder())).build([GraphData(nodes=list(g)) for g in graphs])
    return {n.id: n for n in graph.nodes}


def test_same_concept_in_different_casing_becomes_one_node():
    nodes = build(
        [GraphNode(id="Binary search", outbound_links=["sorted array"])],
        [GraphNode(id="Binary search"), GraphNode(id="Sorted array")],
        [GraphNode(id="binary search", inbound_links=["ALGORITHM"]), GraphNode(id="Algorithm")],
    )

    assert set(nodes) == {"Binary search", "Sorted array", "Algorithm"}
    assert nodes["Binary search"].outbound_links == ["Sorted array"]
    assert nodes["Binary search"].inbound_links == ["Algorithm"]
    assert nodes["Binary search"].aliases == []

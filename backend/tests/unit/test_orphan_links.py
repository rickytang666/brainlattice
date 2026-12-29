"""linking lonely concepts is optional: one that can't be linked is skipped, and the rest still get links."""

import asyncio
import types

import pytest
from tenacity import wait_none

from schemas.graph import GraphData, GraphNode
from services.llm.orphan_link_service import OrphanLinkService


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    monkeypatch.setattr(OrphanLinkService._suggest_links.retry, "wait", wait_none())


def link(replies):
    """links grana, stroma and thylakoid, with the ai's reply for each; returns the graph and the calls made"""
    calls = []

    async def run(concept_id):
        calls.append(concept_id)
        return types.SimpleNamespace(output=replies[concept_id])

    service = object.__new__(OrphanLinkService)
    service._agent = types.SimpleNamespace(run=run)
    service.prompts = types.SimpleNamespace(render=lambda name, concept_id, canonical_list: concept_id)
    graph = GraphData(nodes=[GraphNode(id=concept_id) for concept_id in replies])
    return asyncio.run(service.fix_degree_zero_nodes(graph)), calls


def test_a_concept_with_an_unusable_reply_is_skipped_after_its_retries():
    nothing = '{"outbound": [], "inbound": []}'
    graph, calls = link({"grana": '{"outbound": null}', "stroma": '{"outbound": ["Thylakoid"]}', "thylakoid": nothing})

    links = {node.id: (node.outbound_links, node.inbound_links) for node in graph.nodes}
    assert links == {"grana": ([], []), "stroma": (["thylakoid"], []), "thylakoid": ([], ["stroma"])}
    assert calls == ["grana"] * 3 + ["stroma", "thylakoid"]


def test_a_bug_in_adding_links_is_not_hidden(monkeypatch):
    def broken(self, ids, id_lower_to_canonical, exclude_id):
        raise KeyError("bug")

    monkeypatch.setattr(OrphanLinkService, "_filter_valid", broken)
    with pytest.raises(KeyError):
        link({"grana": '{"outbound": []}'})

"""extraction responses arrive in loose markdown wrappers; truncated fences must still parse,
and chunks that fail anyway are counted rather than silently dropped."""

import asyncio
import traceback
import types

import pytest

from core.errors import describe_error
from core.llm_key import LLMKey
from schemas.graph import GraphData
from services import ingestion_processor
from services.llm.chunk_extractor import ChunkExtractor, ExtractionParseError
from services.llm.concept_validator import ConceptValidator
from services.llm.orphan_link_service import OrphanLinkService
from services.llm.seed_extractor import SeedExtractor
from services.llm.utils import strip_code_fence

LLM = LLMKey("openrouter", "test-key")
GRAPH_JSON = '{"nodes": [{"id": "stroma", "outbound_links": ["thylakoid"]}]}'


@pytest.fixture
def chunk_extractor():
    return ChunkExtractor(LLM)


class TestStripCodeFence:
    @pytest.mark.parametrize(
        "raw",
        [
            f"```json\n{GRAPH_JSON}\n```",
            f"```json\n{GRAPH_JSON}",
            f"```\n{GRAPH_JSON}",
            f"```JSON {GRAPH_JSON}\n```  ",
            GRAPH_JSON,
            f"{GRAPH_JSON}\n```",
        ],
    )
    def test_returns_bare_json(self, raw):
        assert strip_code_fence(raw) == GRAPH_JSON


class TestChunkExtractorParsing:
    def test_unclosed_json_fence_parses(self, chunk_extractor):
        graph = chunk_extractor._parse_graph_data(f"```json\n{GRAPH_JSON}")
        assert [n.id for n in graph.nodes] == ["stroma"]
        assert graph.nodes[0].outbound_links == ["thylakoid"]

    def test_closed_fence_still_parses(self, chunk_extractor):
        graph = chunk_extractor._parse_graph_data(f"```json\n{GRAPH_JSON}\n```")
        assert [n.id for n in graph.nodes] == ["stroma"]

    def test_unclosed_bare_fence_with_list_parses(self, chunk_extractor):
        graph = chunk_extractor._parse_graph_data('```\n[{"id": "grana"}]')
        assert [n.id for n in graph.nodes] == ["grana"]


class TestSeedExtractorParsing:
    def test_unclosed_fence_parses(self):
        seeds = SeedExtractor(LLM)._parse_json_array('```json\n["stroma", "grana"]')
        assert seeds == ["stroma", "grana"]


class TestConceptValidatorParsing:
    @pytest.mark.parametrize("raw", ['```json\n["1859"]\n```', '```json\n["1859"]', '["1859"]\n```', '["1859"]'])
    def test_fenced_list_parses(self, raw):
        assert ConceptValidator(LLM)._parse_json_array(raw) == ["1859"]


class TestOrphanLinkParsing:
    @pytest.mark.parametrize("before", ["```json\n", "```\n", ""])
    @pytest.mark.parametrize("after", ["\n```", ""])
    def test_fenced_links_parse(self, before, after):
        links = OrphanLinkService(LLM)._parse_structured(f'{before}{{"outbound": ["Stroma"], "inbound": []}}{after}')
        assert links == {"outbound": ["stroma"], "inbound": []}


class TestParseFailuresRaise:
    @pytest.mark.parametrize("raw", ["not json at all", '{"edges": []}', '"just a string"'])
    def test_unreadable_response_raises(self, chunk_extractor, raw):
        with pytest.raises(ExtractionParseError):
            chunk_extractor._parse_graph_data(raw)

    @pytest.mark.parametrize("raw", ["Rubisco fixes carbon", '{"nodes": [{"name": "Rubisco fixes carbon"}]}'])
    def test_unreadable_response_is_explained_without_quoting_it(self, chunk_extractor, raw):
        with pytest.raises(ExtractionParseError) as caught:
            chunk_extractor._parse_graph_data(raw)
        assert describe_error(caught.value) == "The AI model's reply couldn't be read. Try again."
        assert "Rubisco" not in "".join(traceback.format_exception(caught.value))

    def test_empty_node_list_is_not_a_failure(self, chunk_extractor):
        assert chunk_extractor._parse_graph_data('{"nodes": []}').nodes == []

    def test_provider_error_propagates(self, chunk_extractor, monkeypatch):
        async def boom(prompt):
            raise RuntimeError("openrouter down")

        monkeypatch.setattr(chunk_extractor, "_call_model", boom)
        with pytest.raises(RuntimeError):
            asyncio.run(chunk_extractor.extract_from_chunk("some text"))


class FakeChunk:
    def __init__(self, text):
        self.page_content = text


def run_extraction(monkeypatch, chunk_texts, fail_on):
    class FakeExtractor:
        def __init__(self, llm):
            pass

        async def extract_from_chunk(self, text, seed_list=None):
            if text in fail_on:
                raise fail_on[text]
            return GraphData(nodes=[{"id": text}])

    monkeypatch.setattr(ingestion_processor, "ChunkExtractor", FakeExtractor)
    monkeypatch.setattr(
        ingestion_processor, "create_extraction_chunks", lambda *a, **kw: [FakeChunk(t) for t in chunk_texts]
    )
    processor = object.__new__(ingestion_processor.IngestionProcessor)
    processor.job_id = "j1"
    processor.jobs = types.SimpleNamespace(update_metadata=lambda job_id, updates: None)
    return asyncio.run(processor._run_graph_extraction("no headers here", LLM))


class TestFailedChunksCounted:
    @pytest.mark.parametrize("error", [ExtractionParseError(), KeyError("nodes")], ids=["bad reply", "bug"])
    def test_failed_chunk_counted_not_dropped(self, monkeypatch, error):
        graphs, stats = run_extraction(
            monkeypatch,
            ["stroma", "thylakoid", "grana"],
            {"thylakoid": error},
        )
        assert [g.nodes[0].id for g in graphs] == ["stroma", "grana"]
        assert stats == {"extraction_chunks": 3, "failed_chunks": 1}

    def test_every_chunk_failing_raises_the_cause(self, monkeypatch):
        cause = RuntimeError("invalid key")
        with pytest.raises(RuntimeError, match="invalid key"):
            run_extraction(monkeypatch, ["a", "b"], {"a": cause, "b": cause})

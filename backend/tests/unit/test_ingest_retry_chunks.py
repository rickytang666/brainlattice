"""a retried ingest must reuse the chunks a previous attempt saved, not store or embed them again."""

import asyncio
import uuid
from typing import ClassVar

import fitz
import httpx
import openai
import pytest
from sqlalchemy.exc import DataError, OperationalError, PendingRollbackError

import core.logger  # noqa: F401  registers logger.success, which the pipeline calls
from core.errors import UserFacingError
from core.llm_key import LLMKey
from db import models
from schemas.graph import GraphData
from services import ingestion_processor
from services.chunking_service import RecursiveMarkdownSplitter
from services.pdf_service import extract_text_from_pdf

PROJECT_ID = uuid.uuid4()
FILE_KEY = "uploads/photosynthesis.pdf"
MARKDOWN = "# Light reactions\nThylakoids split water.\n# Calvin cycle\nRubisco fixes carbon.\n# Stroma\nFluid."
REQUEST = httpx.Request("POST", "https://openrouter.ai/api/v1/chat/completions")


# Not the shared fake: it answers by table and really deletes chunks
class FakeQuery:
    def __init__(self, db, entities):
        self.db = db
        self.entities = entities

    def filter(self, *args):
        return self

    def first(self):
        model = self.entities[0]
        if model is models.File:
            return self.db.files[0] if self.db.files else None
        if model is models.Project:
            return self.db.project
        return None

    def all(self):
        # only the (content, embedding_model) column query reads chunks this way
        return [(c.content, c.embedding_model) for c in self.db.chunks]

    def delete(self, synchronize_session=None):
        removed = len(self.db.chunks)
        self.db.chunks = []
        return removed


class FakeDB:
    """one shared store across attempts, like the real database"""

    def __init__(self):
        self.files = []
        self.chunks = []
        self.project = models.Project(id=PROJECT_ID, status="processing")
        self.save_error = None
        self.needs_rollback = False
        self.in_transaction = False

    def query(self, *entities):
        if self.needs_rollback:
            raise PendingRollbackError("roll back first")
        self.in_transaction = True
        return FakeQuery(self, entities)

    def add(self, row):
        if isinstance(row, models.File):
            row.id = uuid.uuid4()
            self.files.append(row)

    def add_all(self, rows):
        self.chunks.extend(rows)

    def flush(self):
        pass

    def commit(self):
        self.in_transaction = False
        # only saving the chunks fails, not the commits before it
        if self.save_error and self.chunks:
            error, self.save_error = self.save_error, None
            self.needs_rollback = True
            raise error

    def rollback(self):
        self.needs_rollback = False

    def close(self):
        pass


class FakeJobs:
    def __init__(self):
        self.metadata = {"project_id": str(PROJECT_ID), "filename": "photosynthesis.pdf"}
        self.status = None

    def get_job(self, job_id):
        return {"metadata": dict(self.metadata)}

    def start(self, job_id, progress):
        self.status = "processing"
        return True

    def update_progress(self, job_id, status, progress=None, details=None):
        self.status = status
        self.details = details

    def update_metadata(self, job_id, updates):
        self.metadata.update(updates)

    def get_extraction_cache(self, job_id):
        return None

    def set_extraction_cache(self, job_id, data):
        pass


class FakeEmbedder:
    calls: ClassVar[list] = []

    model_name = "local-model"

    def get_embeddings(self, texts):
        FakeEmbedder.calls.append(list(texts))
        return [[0.0] * 384 for _ in texts]


class FakeStorage:
    def download_file(self, key):
        return b"%PDF-fake"


class FakePDF:
    def extract_content(self, path):
        return MARKDOWN


class FakeBuilder:
    def __init__(self, *args):
        pass

    def build(self, graphs):
        return GraphData(nodes=[])


class FakeConnector:
    def __init__(self, *args):
        pass

    def connect_orphans(self, graph):
        return graph


class FakeValidator:
    def __init__(self, llm):
        pass

    async def get_invalid_concepts(self, ids):
        return set()


class FakeOrphans:
    def __init__(self, llm):
        pass

    async def fix_degree_zero_nodes(self, graph):
        return graph


class FakePersistence:
    def __init__(self, db):
        pass

    def save_graph(self, project_id, graph):
        pass


@pytest.fixture
def pipeline(monkeypatch):
    db = FakeDB()
    jobs = FakeJobs()
    FakeEmbedder.calls = []
    monkeypatch.setattr(ingestion_processor, "SessionLocal", lambda: db)
    monkeypatch.setattr(ingestion_processor, "get_storage_service", lambda: FakeStorage())
    monkeypatch.setattr(ingestion_processor, "get_job_service", lambda: jobs)
    monkeypatch.setattr(ingestion_processor, "PDFService", FakePDF)
    monkeypatch.setattr(ingestion_processor, "EmbeddingService", FakeEmbedder)
    monkeypatch.setattr(ingestion_processor, "GraphBuilder", FakeBuilder)
    monkeypatch.setattr(ingestion_processor, "GraphConnector", FakeConnector)
    monkeypatch.setattr(ingestion_processor, "ConceptValidator", FakeValidator)
    monkeypatch.setattr(ingestion_processor, "OrphanLinkService", FakeOrphans)
    monkeypatch.setattr(ingestion_processor, "GraphPersistenceService", FakePersistence)

    def run(extraction_error=None, failed_chunks=0, at_once=1):
        async def extract(self, text, llm):
            if extraction_error:
                raise extraction_error
            return [], {"extraction_chunks": 1, "failed_chunks": failed_chunks}

        monkeypatch.setattr(ingestion_processor.IngestionProcessor, "_run_graph_extraction", extract)

        def process():
            return ingestion_processor.IngestionProcessor(
                job_id=f"job-{uuid.uuid4()}",
                file_key=FILE_KEY,
                llm=LLMKey("anthropic", "test-key"),
                retry_pending=True,
            ).process()

        async def together():
            return await asyncio.gather(*(process() for _ in range(at_once)))

        return asyncio.run(process() if at_once == 1 else together())

    return db, jobs, run


def expected_texts():
    return sorted(c.page_content for c in RecursiveMarkdownSplitter().split_text(MARKDOWN))


def stored_texts(db):
    return sorted(c.content for c in db.chunks)


def test_a_pdf_that_cannot_be_downloaded_marks_the_project_failed(pipeline, monkeypatch):
    db, jobs, run = pipeline

    def missing(self, key):
        raise ValueError("no such file")

    monkeypatch.setattr(FakeStorage, "download_file", missing)
    with pytest.raises(ValueError):
        run()

    assert jobs.status == "failed"
    assert db.project.status == "failed"


def test_a_failed_project_shows_as_processing_while_its_ingest_runs(pipeline, monkeypatch):
    db, _, run = pipeline
    db.project.status = "failed"
    seen = []
    monkeypatch.setattr(FakeStorage, "download_file", lambda self, key: seen.append(db.project.status) or b"%PDF-fake")

    run()

    assert seen == ["processing"]
    assert db.project.status == "complete"


def test_a_failed_save_still_marks_the_project_failed(pipeline):
    db, jobs, run = pipeline
    db.save_error = DataError("insert into files", None, Exception("bad value"))
    with pytest.raises(DataError):
        run()

    assert jobs.status == "failed"
    assert db.project.status == "failed"


def test_a_failed_ingest_saves_a_short_reason_not_the_raw_error(pipeline):
    _, jobs, run = pipeline
    with pytest.raises(RuntimeError):
        run(extraction_error=RuntimeError("could not save: Rubisco fixes carbon"))

    assert jobs.status == "failed"
    assert jobs.details == {"error": "RuntimeError"}


def damaged_pdf(old, new):
    doc = fitz.open()
    doc.new_page().insert_text((72, 72), "Rubisco")
    data = doc.tobytes()
    assert old in data
    return data.replace(old, new)


@pytest.mark.parametrize(
    "pdf",
    [b"not a pdf", damaged_pdf(b"/Count 1", b"/Count 9"), damaged_pdf(b"/Kids[4 0 R]", b"/Kids[2 0 R]")],
    ids=["not a pdf", "wrong page count", "opens but has no readable page"],
)
def test_a_damaged_pdf_fails_with_a_reason_the_user_can_act_on(pipeline, monkeypatch, pdf):
    _, jobs, run = pipeline
    monkeypatch.setattr(FakePDF, "extract_content", lambda self, path: extract_text_from_pdf(pdf))
    with pytest.raises(UserFacingError):
        run()

    assert jobs.details == {"error": "This PDF couldn't be read. It may be damaged."}


class TestRetriedIngest:
    def test_retry_after_extraction_timeout_keeps_one_set_of_chunks(self, pipeline):
        db, jobs, run = pipeline
        with pytest.raises(openai.APITimeoutError):
            run(extraction_error=openai.APITimeoutError(request=REQUEST))
        assert jobs.status == "processing"

        result = run()

        assert jobs.status == "completed"
        assert len(db.files) == 1
        assert stored_texts(db) == expected_texts()
        assert result["chunks"] == len(expected_texts())

    def test_retry_does_not_embed_saved_chunks(self, pipeline):
        _, _, run = pipeline
        with pytest.raises(openai.APITimeoutError):
            run(extraction_error=openai.APITimeoutError(request=REQUEST))
        run()

        assert len(FakeEmbedder.calls) == 1

    def test_partial_set_is_replaced_with_a_full_one(self, pipeline):
        db, _, run = pipeline
        with pytest.raises(openai.APITimeoutError):
            run(extraction_error=openai.APITimeoutError(request=REQUEST))
        db.chunks = db.chunks[:1]

        run()

        assert stored_texts(db) == expected_texts()
        assert len(FakeEmbedder.calls) == 2

    def test_doubled_set_from_an_earlier_retry_is_collapsed(self, pipeline):
        db, _, run = pipeline
        with pytest.raises(openai.APITimeoutError):
            run(extraction_error=openai.APITimeoutError(request=REQUEST))
        db.chunks += [
            models.Chunk(file_id=c.file_id, content=c.content, embedding_model=c.embedding_model) for c in db.chunks
        ]

        run()

        assert stored_texts(db) == expected_texts()
        assert len(FakeEmbedder.calls) == 2

    def test_chunks_from_another_model_are_replaced(self, pipeline):
        db, _, run = pipeline
        with pytest.raises(openai.APITimeoutError):
            run(extraction_error=openai.APITimeoutError(request=REQUEST))
        for chunk in db.chunks:
            chunk.embedding_model = "gemini"

        run()

        assert stored_texts(db) == expected_texts()
        assert {c.embedding_model for c in db.chunks} == {"local-model"}


def test_two_runs_at_once_store_the_chunks_once(pipeline):
    db, _, run = pipeline

    run(at_once=2)

    assert stored_texts(db) == expected_texts()
    assert len(db.files) == 1


@pytest.mark.parametrize(("owner", "step"), [(FakePDF, "extract_content"), (FakeEmbedder, "get_embeddings")])
def test_no_transaction_stays_open_during_a_slow_step(pipeline, monkeypatch, owner, step):
    db, _, run = pipeline
    real, open_during = getattr(owner, step), []

    def watched(*args):
        open_during.append(db.in_transaction)
        return real(*args)

    monkeypatch.setattr(owner, step, watched)
    run()

    assert open_during == [False]


def test_no_transaction_stays_open_for_the_ai_step_when_chunks_are_reused(pipeline, monkeypatch):
    db, _, run = pipeline
    with pytest.raises(openai.APITimeoutError):
        run(extraction_error=openai.APITimeoutError(request=REQUEST))
    open_during = []
    # the first thing to run once the chunks are ready
    monkeypatch.setattr(ingestion_processor, "text_agent", lambda llm: open_during.append(db.in_transaction))

    run()

    assert len(FakeEmbedder.calls) == 1
    assert open_during == [False]


class TestPartCounts:
    """what the project list shows while concepts are being found"""

    PARTS = 3
    TEXT = "# Photosynthesis\n" + "Rubisco fixes carbon. " * 1000

    @pytest.fixture
    def extract(self, pipeline, monkeypatch):
        _, jobs, _ = pipeline
        jobs.metadata.update(extraction_chunks=9, extraction_done=9)  # left by an earlier attempt
        saved = []

        class Seed:
            def __init__(self, llm):
                pass

            async def extract_seed_from_headers(self, headers):
                saved.append(("seed", jobs.metadata["extraction_done"], jobs.metadata["extraction_chunks"]))
                return []

        class Chunks:
            def __init__(self, llm):
                self.calls = 0

            async def extract_from_chunk(self, text, seed_list=None):
                self.calls += 1
                if self.calls == 2:
                    raise RuntimeError("part failed")
                return GraphData(nodes=[])

        real_update = jobs.update_metadata

        def update(job_id, updates):
            real_update(job_id, updates)
            if {"extraction_done", "extraction_chunks"} <= updates.keys():
                saved.append((updates["extraction_done"], updates["extraction_chunks"]))

        jobs.update_metadata = update
        monkeypatch.setattr(ingestion_processor, "SeedExtractor", Seed)
        monkeypatch.setattr(ingestion_processor, "ChunkExtractor", Chunks)

        def run():
            llm = LLMKey("anthropic", "test-key")
            processor = ingestion_processor.IngestionProcessor(job_id="job-1", file_key=FILE_KEY, llm=llm)
            return asyncio.run(processor._run_graph_extraction(self.TEXT, llm))

        return jobs, saved, run

    def test_each_finished_part_is_saved_and_a_failed_one_counts(self, extract):
        _, saved, run = extract

        _, stats = run()

        assert stats == {"extraction_chunks": self.PARTS, "failed_chunks": 1}
        # reset before the seed call, then one save per part
        assert saved == [(0, self.PARTS), ("seed", 0, self.PARTS), (1, self.PARTS), (2, self.PARTS), (3, self.PARTS)]

    def test_a_count_that_cannot_be_saved_does_not_fail_the_ingest(self, extract):
        jobs, _, run = extract

        def broken(job_id, updates):
            raise OperationalError("UPDATE jobs", None, OSError("database is down"))

        jobs.update_metadata = broken

        _, stats = run()

        assert stats == {"extraction_chunks": self.PARTS, "failed_chunks": 1}

    def test_a_bug_in_saving_counts_shows_before_any_ai_call(self, extract):
        jobs, saved, run = extract

        def broken(job_id, updates):
            raise KeyError("bug")

        jobs.update_metadata = broken

        with pytest.raises(KeyError):
            run()
        assert saved == []

    def test_a_bug_in_the_seed_step_is_not_hidden(self, extract, monkeypatch):
        _, _, run = extract

        async def broken(self, headers):
            raise KeyError("bug")

        monkeypatch.setattr(ingestion_processor.SeedExtractor, "extract_seed_from_headers", broken)

        with pytest.raises(KeyError):
            run()

    def test_a_retry_never_shows_the_last_attempts_counts(self, extract, monkeypatch):
        jobs, _, _ = extract
        progress, seen = [], []
        real_progress = jobs.update_progress

        def update_progress(job_id, status, progress_now=None, details=None):
            progress.append(progress_now)
            real_progress(job_id, status, progress_now, details)

        # the first thing to run after progress 60 is saved, and it can take seconds
        def text_agent(llm):
            seen.append((progress[-1], jobs.metadata["extraction_done"]))

        jobs.update_progress = update_progress
        monkeypatch.setattr(ingestion_processor, "text_agent", text_agent)
        llm = LLMKey("anthropic", "test-key")

        asyncio.run(ingestion_processor.IngestionProcessor(job_id="job-1", file_key=FILE_KEY, llm=llm).process())

        assert seen == [(60, None)]

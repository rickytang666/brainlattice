"""the project list says how far each project is, in a fixed number of queries and without raw error text."""

import asyncio
import os
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker
from test_ingest_retry_chunks import FakeEmbedder, FakeOrphans, FakePDF, FakeStorage, FakeValidator

import main
from core import errors
from core.dependencies import UserContext, get_user_context
from core.errors import INGEST_FAILED_MESSAGE
from core.llm_key import LLMKey
from db import models
from db.session import get_db
from schemas.graph import GraphData, GraphNode
from services import ingestion_processor, job_service, stuck_jobs

TEST_DB = os.environ.get("MIGRATE_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not TEST_DB, reason="MIGRATE_TEST_DATABASE_URL not set")

USER = "u"
NEW_FIELDS = {
    "concept_count": None,
    "vault": None,
    "step": None,
    "error": None,
    "failed_parts": None,
    "total_parts": None,
}


@pytest.fixture
def engine():
    schema = f"list_test_{uuid.uuid4().hex[:8]}"
    engine = create_engine(TEST_DB, connect_args={"options": f"-csearch_path={schema}"})
    with engine.begin() as conn:
        conn.execute(text(f"create schema {schema}"))
    models.Base.metadata.create_all(
        engine, tables=[m.__table__ for m in (models.Project, models.Job, models.GraphNode)]
    )
    yield engine
    with engine.begin() as conn:
        conn.execute(text(f"drop schema {schema} cascade"))
    engine.dispose()


@pytest.fixture
def db(engine):
    with Session(engine) as session:
        yield session


@pytest.fixture
def listed(engine, monkeypatch):
    """calls the route as the user and returns its projects, newest first"""

    def session():
        with Session(engine) as session:
            yield session

    monkeypatch.setitem(main.app.dependency_overrides, get_db, session)
    monkeypatch.setitem(
        main.app.dependency_overrides, get_user_context, lambda: UserContext(user_id=USER, is_anonymous=False)
    )
    # its own queries would land on the same database and be counted
    monkeypatch.setattr(stuck_jobs, "check_in_background", lambda: None)
    client = TestClient(main.app)

    def get():
        response = client.get("/api/projects/list")
        assert response.status_code == 200
        return response.json()

    return get


def add_project(db, status="complete", concepts=0, export=None, job=None, user=USER, created_at=None):
    """job is (status, progress, metadata, result), saved as the project's ingest job"""
    project_id = uuid.uuid4()
    metadata = {"s3_key": "uploads/a.pdf"}
    if export:
        metadata["export"] = export
    if job:
        job_status, progress, job_metadata, result = job
        metadata["job_id"] = job_id = str(uuid.uuid4())
        db.add(
            models.Job(
                id=job_id,
                job_type="ingest_pdf",
                status=job_status,
                progress=progress,
                job_metadata={"project_id": str(project_id), **job_metadata},
                result=result,
            )
        )
    db.add(
        models.Project(
            id=project_id,
            title="notes.pdf",
            status=status,
            user_id=user,
            project_metadata=metadata,
            created_at=created_at,
        )
    )
    db.flush()
    db.add_all(models.GraphNode(project_id=project_id, concept_id=f"concept {i}") for i in range(concepts))
    db.commit()
    return str(project_id)


def failed_job(reason):
    return ("failed", 60, {}, {"error": reason})


@pytest.mark.parametrize(
    ("export", "vault"),
    [
        (None, {"state": "not_exported", "failed_notes": 0}),
        ({"status": "none"}, {"state": "not_exported", "failed_notes": 0}),
        ({"status": "pending", "progress": 0}, {"state": "exporting", "failed_notes": 0}),
        (
            {
                "status": "generating",
                "progress": 40,
                "note_failures": {"concept 1": {"attempts": 1, "error": "timed out"}},
            },
            {"state": "exporting", "failed_notes": 0},
        ),
        ({"status": "complete", "failed_notes": 0, "total_notes": 4}, {"state": "ready", "failed_notes": 0}),
        (
            {"status": "complete", "failed_notes": 3, "failed_concepts": ["a", "b", "c"]},
            {"state": "ready", "failed_notes": 3},
        ),
        # an export from before failed notes were counted
        ({"status": "complete", "download_url": "exports/a.zip"}, {"state": "ready", "failed_notes": 0}),
        ({"status": "failed", "error": "timed out", "failed_notes": 2}, {"state": "failed", "failed_notes": 0}),
    ],
    ids=["never exported", "none", "pending", "generating", "ready", "ready, some failed", "old export", "failed"],
)
def test_a_finished_project_has_its_concept_count_and_vault_state(db, listed, export, vault):
    project_id = add_project(db, concepts=4, export=export)

    (project,) = listed()

    assert project == {
        "id": project_id,
        "title": "notes.pdf",
        "status": "complete",
        "created_at": project["created_at"],
        **NEW_FIELDS,
        "concept_count": 4,
        "vault": vault,
    }


def test_a_finished_project_without_concepts_counts_zero(db, listed):
    add_project(db)

    assert listed()[0]["concept_count"] == 0


def step(number, name, done=None, total=None):
    return {"number": number, "of": 3, "name": name, "parts_done": done, "parts_total": total}


@pytest.mark.parametrize(
    ("job", "expected"),
    [
        (("pending", 0, {}, None), step(1, "reading_pdf")),
        (("processing", 20, {}, None), step(1, "reading_pdf")),
        # counts left by an earlier attempt aren't shown outside the step they belong to
        (("processing", 40, {"extraction_chunks": 19, "extraction_done": 19}, None), step(1, "reading_pdf")),
        (("processing", 60, {"extraction_chunks": 19, "extraction_done": 7}, None), step(2, "finding_concepts", 7, 19)),
        (("processing", 60, {"extraction_chunks": 19, "extraction_done": 0}, None), step(2, "finding_concepts", 0, 19)),
        (("processing", 60, {}, None), step(2, "finding_concepts")),
        # a job from before the done count was saved
        (("processing", 60, {"extraction_chunks": 19}, None), step(2, "finding_concepts")),
        (("processing", 80, {"extraction_chunks": 19, "extraction_done": 19}, None), step(3, "linking_concepts")),
    ],
    ids=["queued", "reading", "reading on a retry", "finding", "finding, none done", "no counts", "old job", "linking"],
)
def test_a_running_project_has_its_step_and_parts(db, listed, job, expected):
    add_project(db, status="processing", concepts=5, job=job)

    (project,) = listed()

    assert project["status"] == "processing"
    assert project["progress"] == job[1]
    assert project["step"] == expected
    # concepts left by an earlier run aren't counted while duplicates can still be merged
    assert (project["concept_count"], project["vault"], project["error"]) == (None, None, None)


def test_a_running_project_keeps_its_retry_message(db, listed):
    add_project(db, status="processing", job=("processing", 20, {"message": errors.RETRYING_MESSAGE}, None))

    (project,) = listed()

    assert project["message"] == errors.RETRYING_MESSAGE
    assert project["step"]["number"] == 1


def test_an_upload_that_has_no_job_yet_has_no_step(db, listed):
    add_project(db, status="processing")

    (project,) = listed()

    assert project["status"] == "processing"
    assert "progress" not in project and "message" not in project
    assert project["step"] is None


def test_an_upload_that_never_got_a_job_is_failed_with_the_plain_fallback(db, listed):
    add_project(db, status="processing", created_at=datetime.now(UTC) - timedelta(minutes=11))

    (project,) = listed()

    assert project["status"] == "failed"
    assert project["error"] == INGEST_FAILED_MESSAGE
    assert project["step"] is None


@pytest.mark.parametrize(
    "reason",
    [errors.DAILY_QUOTA_MESSAGE, errors.EMPTY_PDF_MESSAGE, errors.INGEST_STOPPED_MESSAGE, "Provider returned HTTP 500"],
)
def test_a_failed_project_returns_the_reason_saved_with_its_job(db, listed, reason):
    add_project(db, status="failed", concepts=2, job=failed_job(reason))

    (project,) = listed()

    assert project["status"] == "failed"
    assert project["error"] == reason
    assert "progress" not in project
    assert (project["concept_count"], project["vault"], project["step"]) == (None, None, None)


def test_a_job_that_failed_before_its_project_did_shows_as_failed_with_its_reason(db, listed):
    add_project(db, status="processing", job=failed_job(errors.UNREADABLE_PDF_MESSAGE))

    (project,) = listed()

    assert project["status"] == "failed"
    assert project["progress"] == 60
    assert project["error"] == errors.UNREADABLE_PDF_MESSAGE
    assert project["step"] is None


@pytest.mark.parametrize(
    "reason",
    [
        "Incorrect API key provided: sk-proj-abc123",
        '(psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint "uq_graph_nodes"',
        "KeyError",
        None,
    ],
    ids=["provider text with part of a key", "database text", "class name", "no reason"],
)
def test_a_raw_saved_reason_is_replaced_with_the_plain_fallback(db, listed, reason):
    add_project(db, status="failed", job=("failed", 20, {}, reason and {"error": reason}))

    assert listed()[0]["error"] == INGEST_FAILED_MESSAGE


def test_a_failed_project_whose_job_is_gone_gets_the_plain_fallback(db, listed):
    project_id = add_project(db, status="failed", job=failed_job(errors.DAILY_QUOTA_MESSAGE))
    db.query(models.Job).delete()
    db.commit()
    add_project(db, status="failed")

    projects = listed()

    assert [p["error"] for p in projects] == [INGEST_FAILED_MESSAGE] * 2
    assert project_id in {p["id"] for p in projects}


def test_a_reason_from_a_job_that_is_running_again_is_not_shown(db, listed):
    # the stuck job check failed the project, then a late worker picked the job up
    add_project(db, status="failed", job=("processing", 20, {}, {"error": errors.DAILY_QUOTA_MESSAGE}))

    assert listed()[0]["error"] == INGEST_FAILED_MESSAGE


def test_only_the_callers_projects_are_listed(db, listed):
    mine = add_project(db, concepts=1)
    add_project(db, concepts=3, user="someone else")

    assert [(p["id"], p["concept_count"]) for p in listed()] == [(mine, 1)]


def add_one_of_each(db):
    add_project(db, concepts=3, export={"status": "complete", "failed_notes": 1})
    add_project(db, status="processing", job=("processing", 60, {"extraction_chunks": 4, "extraction_done": 1}, None))
    add_project(db, status="failed", job=failed_job(errors.DAILY_QUOTA_MESSAGE))
    add_project(db, status="processing")


def test_the_number_of_queries_does_not_grow_with_the_number_of_projects(db, engine, listed):
    statements = []
    event.listen(engine, "before_cursor_execute", lambda conn, cursor, statement, *rest: statements.append(statement))

    def queries():
        statements.clear()
        projects = listed()
        return len(projects), list(statements)

    add_one_of_each(db)
    few, few_queries = queries()
    for _ in range(5):
        add_one_of_each(db)
    many, many_queries = queries()

    assert (few, many) == (4, 24)
    assert len(few_queries) == len(many_queries) == 3
    # whole json columns can hold a graph or every failed note, so only single values are read
    assert not any("extraction_cache" in q or "node_metadata" in q for q in many_queries)


def test_a_user_with_no_projects_costs_one_query(engine, listed):
    statements = []
    event.listen(engine, "before_cursor_execute", lambda conn, cursor, statement, *rest: statements.append(statement))

    assert listed() == []
    assert len(statements) == 1


class TestPartsThatCouldNotBeRead:
    """from the parts the ai fails on, through the real ingest and database, to the list reply"""

    @pytest.fixture
    def ingest(self, db, engine, monkeypatch):
        """adds an uploaded project, then runs its ingest with the ai failing on the parts with these numbers"""
        models.File.__table__.create(engine)
        for module in (ingestion_processor, job_service):
            monkeypatch.setattr(module, "SessionLocal", sessionmaker(engine, autoflush=False))
        for name, fake in {
            "get_storage_service": FakeStorage,
            "PDFService": FakePDF,
            "EmbeddingService": FakeEmbedder,
            "ConceptValidator": FakeValidator,
            "OrphanLinkService": FakeOrphans,
        }.items():
            monkeypatch.setattr(ingestion_processor, name, fake)
        # long enough for three parts, with no headings, so there is no seed call to the ai
        monkeypatch.setattr(FakePDF, "extract_content", lambda self, path: "Rubisco fixes carbon. " * 1000)

        async def skip(*args):
            """the test database has no vector type for the chunks table"""

        monkeypatch.setattr(ingestion_processor.IngestionProcessor, "_save_chunks", skip)

        project_id = add_project(db, status="processing", job=("pending", 0, {"filename": "notes.pdf"}, None))
        (job_id,) = db.query(models.Job.id).one()
        db.commit()

        def run(failing=()):
            class Extractor:
                def __init__(self, llm):
                    self.calls = 0

                async def extract_from_chunk(self, text, seed_list=None):
                    self.calls += 1
                    if self.calls in failing:
                        raise RuntimeError("part failed")
                    return GraphData(nodes=[GraphNode(id="rubisco")])

            monkeypatch.setattr(ingestion_processor, "ChunkExtractor", Extractor)
            llm = LLMKey("anthropic", "test-key")
            asyncio.run(ingestion_processor.IngestionProcessor(job_id=job_id, file_key="a.pdf", llm=llm).process())

        return project_id, job_id, run

    def test_they_are_listed_even_after_the_job_is_deleted(self, db, listed, ingest):
        project_id, _, run = ingest

        run(failing=[2])

        (project,) = before = listed()
        assert (project["id"], project["status"], project["concept_count"]) == (project_id, "complete", 1)
        assert (project["failed_parts"], project["total_parts"]) == (1, 3)

        db.query(models.Job).delete()
        db.commit()
        assert listed() == before

    def test_a_later_run_that_reads_every_part_clears_the_count(self, listed, ingest):
        _, _, run = ingest
        run(failing=[1, 2])
        assert listed()[0]["failed_parts"] == 2

        run()

        assert (listed()[0]["failed_parts"], listed()[0]["total_parts"]) == (0, 3)

    def test_results_saved_by_an_overlapping_run_keep_their_count(self, listed, ingest, monkeypatch):
        _, job_id, run = ingest
        read_pdf = FakePDF.extract_content

        def overlapped(self, path):
            jobs = job_service.PostgresJobService()
            jobs.update_metadata(job_id, {"extraction_chunks": 14, "failed_chunks": 2})
            jobs.set_extraction_cache(job_id, [{"nodes": [{"id": "rubisco"}]}])
            return read_pdf(self, path)

        monkeypatch.setattr(FakePDF, "extract_content", overlapped)
        run()

        assert (listed()[0]["failed_parts"], listed()[0]["total_parts"]) == (2, 14)

    @pytest.mark.parametrize("status", ["processing", "failed"])
    def test_a_count_from_an_earlier_run_only_shows_on_a_finished_project(self, db, listed, status):
        add_project(db, status=status, job=("processing", 20, {}, None))
        db.query(models.Project).update({"failed_parts": 2, "total_parts": 14})
        db.commit()

        assert (listed()[0]["failed_parts"], listed()[0]["total_parts"]) == (None, None)

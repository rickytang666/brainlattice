"""every failure leaves its cause in the logs once, without quoting a token, the ai provider or its reply."""
import asyncio
import base64
import json
import os
import subprocess
import sys
import types

import jwt
import openai
import pydantic
import pytest
from fastapi import HTTPException
from pydantic_ai.exceptions import ModelHTTPError, UnexpectedModelBehavior
from sqlalchemy.exc import DataError, OperationalError
from tenacity import wait_none

import db.session
from core import auth
from core.errors import UserFacingError, to_http_error
from core.logger import log_job_failed
from db import models
from export_harness import PROJECT_ID, FakeDB, harness, run_until_done  # noqa: F401 (harness is a fixture)
from routers import worker
from schemas.graph import GraphData, GraphNode
from services import ingestion_processor
from services.llm.concept_validator import ConceptValidator
from services.llm.orphan_link_service import OrphanLinkService
from services.llm.seed_extractor import SeedExtractor
from test_http_errors import provider_error
from test_ingest_retry_chunks import pipeline  # noqa: F401 (fixture)
from test_job_logs import entries  # noqa: F401 (fixture)
from test_task_dispatch import LLM, FakeQueue, configure, jobs  # noqa: F401 (configure and jobs are fixtures)

SECRET = "sentence-from-the-pdf"


def messages(entries, text):
    return [e["message"] for e in entries() if text in e["message"]]


class TestFailedRequests:
    def test_an_unreachable_database_leaves_its_traceback(self, entries):
        assert to_http_error(OperationalError("SELECT 1", {}, Exception("neon is down")), "graph get").status_code == 503
        (entry,) = entries()
        assert (entry["severity"], entry["message"]) == ("WARNING", "graph get returned 503: connection error")
        assert "neon is down" in entry["traceback"]

    def test_a_plain_value_error_leaves_its_traceback(self, entries):
        assert to_http_error(ValueError("bad id"), "get").status_code == 400
        (entry,) = entries()
        assert "ValueError: bad id" in entry["traceback"]

    def test_a_users_own_mistake_is_not_logged(self, entries):
        to_http_error(UserFacingError("an api key is required"), "export")
        assert entries() == []

    @pytest.mark.parametrize("cls,code", [(openai.AuthenticationError, 401), (openai.RateLimitError, 429)])
    def test_a_provider_error_leaves_its_status_but_not_its_text(self, entries, cls, code):
        to_http_error(provider_error(cls, code), "note generation")
        (entry,) = entries()
        assert f"http {code}" in entry["message"]
        assert "sk-abc" not in str(entry)


    def test_bad_data_we_sent_the_database_leaves_its_traceback(self, entries):
        assert to_http_error(DataError("UPDATE x", {}, Exception("integer out of range")), "save").status_code == 400
        assert "integer out of range" in entries()[0]["traceback"]


def ai_errors():
    try:
        GraphNode(id={"text": SECRET})
    except pydantic.ValidationError as e:
        invalid = e
    return [
        provider_error(openai.UnprocessableEntityError, 422, SECRET),
        ModelHTTPError(422, "some-model", body={"message": SECRET}),
        UnexpectedModelBehavior("bad reply", body=SECRET),
        invalid,
    ]


class TestTracebacksOfAIErrors:
    @pytest.mark.parametrize("error", ai_errors(), ids=lambda e: type(e).__name__)
    @pytest.mark.parametrize("log", [log_job_failed, lambda e: to_http_error(e, "note generation")], ids=["job", "request"])
    def test_keep_where_it_failed_and_its_type_but_no_text(self, entries, log, error):
        def step_that_failed():
            raise error

        # an error that repeats the text of the one it wraps
        try:
            try:
                step_that_failed()
            except Exception as e:
                raise RuntimeError(f"step failed: {e}") from e
        except RuntimeError as wrapper:
            log(wrapper)

        (entry,) = entries()
        assert "in step_that_failed" in entry["stack_trace"] and type(error).__name__ in entry["stack_trace"]
        assert SECRET not in str(entry)


class TestAIStepErrors:
    async def run_step(self, step, error):
        async def fail(prompt):
            raise error

        agent = types.SimpleNamespace(run=fail)
        prompts = types.SimpleNamespace(render=lambda *args, **kwargs: "prompt")
        service = object.__new__(step)
        service._agent, service.prompts = agent, prompts
        if step is SeedExtractor:
            await service.extract_seed_from_headers("# Cells")
        elif step is ConceptValidator:
            await service.get_invalid_concepts(["cell"])
        else:
            await service.fix_degree_zero_nodes(GraphData(nodes=[GraphNode(id="cell")]))

    @pytest.fixture(autouse=True)
    def no_waiting(self, monkeypatch):
        monkeypatch.setattr(SeedExtractor._call_model.retry, "wait", wait_none())
        monkeypatch.setattr(OrphanLinkService._suggest_links.retry, "wait", wait_none())
        monkeypatch.setattr(ConceptValidator._call_model.retry, "wait", wait_none())

    @pytest.mark.parametrize("step", [SeedExtractor, OrphanLinkService, ConceptValidator])
    def test_the_line_shows_the_status_not_the_retry_wrapper(self, entries, step):
        asyncio.run(self.run_step(step, provider_error(openai.AuthenticationError, 401)))
        (line,) = messages(entries, "failed")
        assert "http 401" in line and "RetryError" not in line

    @pytest.mark.parametrize("step", [SeedExtractor, OrphanLinkService, ConceptValidator])
    def test_the_models_reply_is_never_quoted(self, entries, step):
        asyncio.run(self.run_step(step, UnexpectedModelBehavior("bad reply", body=SECRET)))
        assert messages(entries, "failed")
        assert SECRET not in str(entries())


class TestQueueing:
    @pytest.fixture
    def project(self, monkeypatch):
        project = models.Project(id=PROJECT_ID, user_id="u", status="processing", project_metadata={})

        class Session(FakeDB):
            get = lambda self, model, key: project  # noqa: E731
            __enter__ = lambda self: self  # noqa: E731
            __exit__ = lambda self, *args: None  # noqa: E731

        monkeypatch.setattr(db.session, "SessionLocal", lambda: Session(project, []))
        return project

    def start(self, orchestrator, how):
        if how == "init":
            return orchestrator.init_ingestion("notes.pdf", b"%PDF", project_id=str(PROJECT_ID), user_id="u", llm=LLM)
        if how == "finalize":
            return orchestrator.finalize_ingestion(str(PROJECT_ID), "uploads/a.pdf", "notes.pdf", LLM, user_id="u")
        return orchestrator.retry_ingestion("job_1", user_id="u", llm=LLM)

    @pytest.mark.parametrize("how", ["init", "finalize", "retry"])
    def test_a_queued_job_leaves_one_line_with_ids_and_no_filename(self, configure, jobs, project, entries, how):
        asyncio.run(self.start(configure(FakeQueue()), how))
        (line,) = messages(entries, "queued")
        assert "project" in line and "job" in line
        assert "notes.pdf" not in str(entries())
        assert project.status == "processing"


class TestJobEndings:
    def test_a_pdf_with_no_text_fails_without_naming_the_file(self, pipeline, monkeypatch):
        _, jobs, run = pipeline
        monkeypatch.setattr(ingestion_processor.PDFService, "extract_content", lambda self, path: " ")
        with pytest.raises(ValueError, match="^the PDF is empty"):
            run()
        assert jobs.metadata["filename"] not in str(jobs.details)

    def test_an_ingest_with_failed_chunks_ends_with_a_warning(self, pipeline, entries):
        _, _, run = pipeline
        run(failed_chunks=1)
        (entry,) = [e for e in entries() if "pipeline complete" in e["message"]]
        assert entry["severity"] == "WARNING"
        assert "1 of 1 chunks failed" in entry["message"]

    def test_an_export_with_failed_notes_ends_with_a_warning(self, harness, entries):
        processor, *_ = harness(["grana", "stroma"], {"grana": lambda: provider_error(openai.UnprocessableEntityError, 422)})
        assert run_until_done(processor)["failed_notes"] == 1
        (entry,) = [e for e in entries() if "assembled vault" in e["message"]]
        assert entry["severity"] == "WARNING"
        assert "1/2 notes" in entry["message"]

    def test_an_export_that_lost_its_hold_says_so_once(self, harness, entries):
        processor, *_ = harness(["grana"], {})
        assemble = processor._assemble_vault

        async def lose_the_hold(*args):
            harness.hold.token = "someone-else"
            return await assemble(*args)

        processor._assemble_vault = lose_the_hold
        run_until_done(processor)
        assert len(messages(entries, "lost the export hold")) == 1

    def test_an_export_that_kept_its_hold_does_not(self, harness, entries):
        processor, *_ = harness(["grana"], {})
        run_until_done(processor)
        assert messages(entries, "lost the export hold") == []


class TestRejectedTokens:
    # the shapes google's parser quotes back: too few parts, an unreadable part, and a part that isn't an object
    TOKENS = [
        SECRET,
        f"{SECRET}.{SECRET}.{SECRET}",
        ".".join([base64.urlsafe_b64encode(f'"{SECRET}"'.encode()).decode()] * 3),
    ]

    @pytest.mark.parametrize("token", TOKENS)
    def test_a_malformed_worker_token_is_not_logged(self, monkeypatch, entries, token):
        monkeypatch.setattr(worker.settings, "CLOUD_TASKS_INVOKER_SA", "invoker@example.com")
        monkeypatch.setattr(worker.settings, "WORKER_PUBLIC_URL", "https://worker.invalid")
        monkeypatch.setattr("google.oauth2.id_token._fetch_certs", lambda *args: {})
        with pytest.raises(HTTPException):
            worker.verify_task_caller(authorization=f"Bearer {token}")
        assert messages(entries, "rejected worker token: ")
        assert token[:20] not in str(entries()) and SECRET not in str(entries())

    @pytest.mark.parametrize("token", TOKENS)
    def test_a_malformed_sign_in_token_is_not_in_the_error_we_log(self, monkeypatch, token):
        monkeypatch.setattr(auth, "_get_jwk_client", lambda: jwt.PyJWKClient("https://clerk.invalid/jwks"))
        with pytest.raises(auth.InvalidToken) as exc:
            auth.verify_clerk_token(token)
        assert token[:20] not in str(exc.value) and SECRET not in str(exc.value)


def test_classifying_an_error_loads_no_ai_library():
    script = """
import json, sys
from core.errors import describe_error, is_transient, to_http_error
error = ValueError("the PDF is empty")
results = [is_transient(error), describe_error(error), to_http_error(error, "upload").status_code]
loaded = [m for m in ("anthropic", "openai", "google.genai", "pydantic_ai", "httpx2") if m in sys.modules]
print(json.dumps([results, loaded]))
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, env=os.environ, check=True)
    results, loaded = json.loads(done.stdout.splitlines()[-1])

    assert results == [False, "the PDF is empty", 400]
    assert loaded == []

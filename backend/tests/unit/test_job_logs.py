"""a failed job must be findable in cloud logging: ids on every line, and one error entry with the traceback."""

import asyncio
import io
import json
import logging
import subprocess
import sys
import textwrap
import time

import openai
import pytest

from core.logger import CloudJsonFormatter, ColorFormatter
from export_harness import client_error, harness, timeout  # noqa: F401 (harness is a fixture)
from routers import worker
from services import export_hold, export_processor, ingestion_processor, task_orchestrator
from services.export_processor import ExportProcessor
from test_worker_retries import (  # noqa: F401 (client and jobs are fixtures)
    EXPORT,
    FIRST_ATTEMPT,
    INGEST,
    LAST_ATTEMPT,
    client,
    ingest_processor,
    jobs,
    status_error,
)

INGEST_WITH_PROJECT = {**INGEST, "project_id": "p1"}


@pytest.fixture
def entries():
    """every log record so far, as cloud logging would receive it"""
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(CloudJsonFormatter())
    root = logging.getLogger()
    level = root.level
    root.addHandler(handler)
    root.setLevel(logging.INFO)
    yield lambda: [json.loads(line) for line in stream.getvalue().splitlines()]
    root.removeHandler(handler)
    root.setLevel(level)


def ours(entries):
    return [e for e in entries if e["logger"].split(".")[0] in ("routers", "services", "jobs")]


def errors(entries):
    return [e for e in entries if e["severity"] in ("ERROR", "CRITICAL")]


def use_ingest(monkeypatch, error):
    # built first, because it needs the real class that is replaced below
    processor = ingest_processor(monkeypatch, error, retry_pending=False)

    def build(**kwargs):
        processor.retry_pending = kwargs["retry_pending"]
        return processor

    monkeypatch.setattr(ingestion_processor, "IngestionProcessor", build)


def use_export(monkeypatch, harness, error=None, concepts=("grana", "stroma")):
    processor, *_ = harness(list(concepts), {})

    async def enqueue(hold_token):
        raise error()

    # with no time left, the step tries to queue the next one, where `error` is raised
    if error:
        monkeypatch.setattr(export_processor, "NOTE_TIME_BUDGET_SECONDS", 0)
        monkeypatch.setattr(export_processor, "NOTE_CONCURRENCY", 1)
        processor._enqueue_next_step = enqueue

    def build(**kwargs):
        processor.retry_pending = kwargs["retry_pending"]
        return processor

    monkeypatch.setattr(export_processor, "ExportProcessor", build)


class TestFormat:
    def test_an_error_is_one_entry_with_its_casing_and_traceback(self, entries):
        try:
            raise KeyError("Neon_DB /tmp/ABC.pdf")
        except KeyError:
            logging.getLogger("services.x").exception("User_2AbC failed")

        (entry,) = entries()
        assert (entry["severity"], entry["message"], entry["logger"]) == ("ERROR", "User_2AbC failed", "services.x")
        assert entry["stack_trace"].startswith("Traceback (most recent call last):")
        assert entry["stack_trace"].endswith("KeyError: 'Neon_DB /tmp/ABC.pdf'")

    def test_local_lines_are_colored_and_leave_casing_and_the_record_alone(self):
        record = logging.LogRecord("services.x", logging.ERROR, "x.py", 1, "Job Failed", None, None)
        line = ColorFormatter().format(record)
        assert line.startswith(ColorFormatter.RED) and "| ERROR   | services.x | Job Failed" in line
        assert record.levelname == "ERROR"

    def test_success_uses_a_severity_cloud_logging_knows(self, entries):
        logging.getLogger("services.x").success("done")
        assert entries()[0]["severity"] == "NOTICE"

    def test_a_uvicorn_crash_on_cloud_run_is_json_too(self):
        script = textwrap.dedent("""
            import logging, uvicorn
            from core.logger import setup_logger
            uvicorn.Config("main:app")
            setup_logger()
            logging.getLogger("uvicorn.access").info("GET /health")
            try:
                raise RuntimeError("Boom")
            except RuntimeError:
                logging.getLogger("uvicorn.error").exception("Exception in ASGI application")
        """)
        run = subprocess.run(
            [sys.executable, "-c", script], capture_output=True, text=True, check=True, env={"K_SERVICE": "api"}
        )
        (line,) = run.stdout.splitlines()
        assert run.stderr == ""
        assert json.loads(line)["stack_trace"].endswith("RuntimeError: Boom")


class TestJobFailed:
    def assert_one_failure(self, entries, cause, **ids):
        (entry,) = errors(entries)
        assert cause in entry["stack_trace"]
        assert entry["event"] == "job_failed"
        assert entry["stack_trace"].startswith("Traceback")
        assert {name: entry.get(name) for name in ids} == ids

    def test_ingest_that_no_retry_can_fix(self, client, jobs, monkeypatch, entries):
        use_ingest(monkeypatch, status_error(openai.AuthenticationError, 401))
        client.post("/worker", json=INGEST_WITH_PROJECT, headers=FIRST_ATTEMPT)
        self.assert_one_failure(
            entries(), "AuthenticationError", job_id="j1", project_id="p1", action="ingest", retry_count=0
        )

    def test_ingest_out_of_retries(self, client, jobs, monkeypatch, entries):
        use_ingest(monkeypatch, timeout())
        client.post("/worker", json=INGEST_WITH_PROJECT, headers=LAST_ATTEMPT)
        self.assert_one_failure(
            entries(), "APITimeoutError", job_id="j1", project_id="p1", action="ingest", retry_count=2
        )

    def test_export_that_no_retry_can_fix(self, client, monkeypatch, harness, entries):
        use_export(monkeypatch, harness, lambda: client_error(401))
        assert client.post("/worker", json=EXPORT, headers=FIRST_ATTEMPT).json()["status"] == "failed"
        self.assert_one_failure(entries(), "BadRequestError", project_id="p1", action="prepare_export", retry_count=0)

    def test_export_out_of_retries(self, client, monkeypatch, harness, entries):
        use_export(monkeypatch, harness, timeout)
        client.post("/worker", json=EXPORT, headers=LAST_ATTEMPT)
        self.assert_one_failure(entries(), "APITimeoutError", project_id="p1", action="prepare_export", retry_count=2)

    @pytest.mark.parametrize("action", ["ingest", "prepare_export"])
    def test_an_attempt_that_will_be_retried_is_only_a_warning(
        self, client, jobs, monkeypatch, harness, entries, action
    ):
        use_ingest(monkeypatch, timeout())
        use_export(monkeypatch, harness, timeout)
        task = INGEST_WITH_PROJECT if action == "ingest" else EXPORT
        assert client.post("/worker", json=task, headers=FIRST_ATTEMPT).status_code == 500

        assert errors(entries()) == []
        (entry,) = [e for e in entries() if "traceback" in e]
        assert entry["severity"] == "WARNING"
        # error reporting would email about this one
        assert "stack_trace" not in entry

    @pytest.mark.parametrize("header,failures", [(FIRST_ATTEMPT, 0), (LAST_ATTEMPT, 1)])
    def test_an_export_that_cannot_queue_its_next_step(self, client, monkeypatch, harness, entries, header, failures):
        enqueue_next_step = ExportProcessor._enqueue_next_step
        use_export(monkeypatch, harness, timeout)
        processor = export_processor.ExportProcessor(retry_pending=False)
        processor._enqueue_next_step = lambda token: enqueue_next_step(processor, token)
        for service in ("get_storage_service", "get_job_service", "get_queue_service"):
            monkeypatch.setattr(task_orchestrator, service, lambda: None)

        def refuse(self, payload, background_tasks=None):
            raise timeout()

        monkeypatch.setattr(task_orchestrator.TaskOrchestrator, "_dispatch", refuse)
        client.post("/worker", json=EXPORT, headers=header)

        assert sum("stack_trace" in e or "traceback" in e for e in entries()) == 1
        assert [e.get("event") for e in errors(entries())] == ["job_failed"] * failures


class TestTaskFields:
    def test_every_line_of_an_export_names_its_project(self, client, monkeypatch, harness, entries):
        use_export(monkeypatch, harness, concepts=[f"c{i}" for i in range(12)])
        client.post("/worker", json=EXPORT, headers=FIRST_ATTEMPT)

        lines = ours(entries())
        assert sum("generated note" in e["message"] for e in lines) == 12
        assert {(e.get("project_id"), e.get("action"), e.get("retry_count")) for e in lines} == {
            ("p1", "prepare_export", 0)
        }

    def test_two_jobs_at_once_keep_their_own_ids(self, monkeypatch, entries):
        class Slow:
            def __init__(self, **kwargs):
                self.job_id = kwargs["job_id"]

            async def process(self):
                await asyncio.sleep(0.01)
                logging.getLogger("services.slow").info(self.job_id)
                return {}

        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", Slow)

        async def main():
            tasks = [worker.WorkerTask(job_id=j, file_key="f") for j in ("a", "b")]
            await asyncio.gather(*(worker.run_task(t, authorized=True, retry_count=None) for t in tasks))
            logging.getLogger("services.slow").info("after")

        asyncio.run(main())
        lines = [e for e in entries() if e["logger"] == "services.slow"]
        assert [(e["message"], e.get("job_id")) for e in lines] == [("a", "a"), ("b", "b"), ("after", None)]

    def test_the_hold_renewal_thread_keeps_the_ids(self, monkeypatch, entries):
        monkeypatch.setattr(export_hold, "RENEW_SECONDS", 0.01)

        def no_database():
            raise RuntimeError("no database")

        monkeypatch.setattr(export_hold, "SessionLocal", no_database)
        with worker.task_log_fields(project_id="p1", retry_count=1):
            stopped = export_hold.start_renewing("p1", "token")
        deadline = time.monotonic() + 5
        while not entries() and time.monotonic() < deadline:
            time.sleep(0.01)
        stopped.set()
        assert (entries()[0]["project_id"], entries()[0]["retry_count"]) == ("p1", 1)
        assert entries()[0]["severity"] == "WARNING"

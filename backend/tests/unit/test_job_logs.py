"""log lines must be readable in cloud logging, with the job's ids on every line it writes."""
import asyncio
import io
import json
import logging
import subprocess
import sys
import textwrap
import time

import pytest

from core.logger import CloudJsonFormatter, LowercaseColorFormatter
from export_harness import harness  # noqa: F401 (harness is a fixture)
from routers import worker
from services import export_hold, export_processor, ingestion_processor
from test_worker_retries import EXPORT, FIRST_ATTEMPT, client  # noqa: F401 (client is a fixture)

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


def use_export(monkeypatch, harness, concepts):
    processor, *_ = harness(list(concepts), {})
    monkeypatch.setattr(export_processor, "ExportProcessor", lambda **kwargs: processor)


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

    def test_local_lines_stay_colored_and_leave_the_record_alone(self):
        record = logging.LogRecord("services.x", logging.ERROR, "x.py", 1, "Job Failed", None, None)
        line = LowercaseColorFormatter().format(record)
        assert line.startswith(LowercaseColorFormatter.RED) and "| error   | services.x | job failed" in line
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


class TestTaskFields:
    def test_every_line_of_an_export_names_its_project(self, client, monkeypatch, harness, entries):
        use_export(monkeypatch, harness, concepts=[f"c{i}" for i in range(12)])
        client.post("/worker", json=EXPORT, headers=FIRST_ATTEMPT)

        lines = ours(entries())
        assert sum("generated note" in e["message"] for e in lines) == 12
        assert {(e.get("project_id"), e.get("action"), e.get("retry_count")) for e in lines} == {("p1", "prepare_export", 0)}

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

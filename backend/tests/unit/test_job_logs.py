"""log lines must be readable in cloud logging."""
import io
import json
import logging
import subprocess
import sys
import textwrap

import pytest

from core.logger import CloudJsonFormatter, LowercaseColorFormatter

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

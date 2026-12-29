"""cloud tasks retries any non-2xx, so the worker must 500 only when a retry can help."""

import asyncio

import httpx
import httpx2
import openai
import pydantic
import pytest
from botocore.exceptions import ClientError, IncompleteReadError
from fastapi import FastAPI
from fastapi.testclient import TestClient
from google.genai import errors as genai_errors
from s3transfer.exceptions import RetriesExceededError
from tenacity import RetryError, retry, stop_after_attempt

from core.errors import RETRYING_MESSAGE, describe_error, is_transient
from routers import worker
from services import export_processor, ingestion_processor, task_runner
from services.storage_service import StorageError

REQUEST = httpx.Request("POST", "https://openrouter.ai/api/v1/chat/completions")


class Strict(pydantic.BaseModel):
    count: int


def status_error(cls, code):
    return cls("provider said no", response=httpx.Response(code, request=REQUEST), body=None)


def wrapped_in_tenacity(error):
    @retry(stop=stop_after_attempt(1))
    def call():
        raise error

    try:
        call()
    except RetryError as e:
        return e


def wrapped_in_storage_error(error):
    try:
        try:
            raise error
        except Exception as inner:
            raise StorageError(f"failed to download from r2: {inner}") from inner
    except StorageError as e:
        return e


TRANSIENT = {
    "openai timeout": openai.APITimeoutError(request=REQUEST),
    "openai connection": openai.APIConnectionError(request=REQUEST),
    "openrouter 429": status_error(openai.RateLimitError, 429),
    "openrouter 503": status_error(openai.InternalServerError, 503),
    "gemini 500": genai_errors.ServerError(500, {"error": {"message": "internal"}}),
    "gemini 429": genai_errors.ClientError(429, {"error": {"message": "quota"}}),
    "httpx read timeout": httpx.ReadTimeout("slow", request=REQUEST),
    "gemini dropped connection": httpx2.RemoteProtocolError("server disconnected"),
    "gemini read timeout": httpx2.ReadTimeout("slow"),
    "asyncio timeout": TimeoutError(),
    "retried timeout": wrapped_in_tenacity(openai.APITimeoutError(request=REQUEST)),
    "download that kept breaking off": wrapped_in_storage_error(
        RetriesExceededError(IncompleteReadError(actual_bytes=3, expected_bytes=100))
    ),
    "wrapped 502": wrapped_in_storage_error(status_error(openai.InternalServerError, 502)),
}

PERMANENT = {
    "openrouter 400": status_error(openai.BadRequestError, 400),
    "openrouter 401 invalid key": status_error(openai.AuthenticationError, 401),
    "openrouter 402 out of credit": status_error(openai.APIStatusError, 402),
    "openrouter 403": status_error(openai.PermissionDeniedError, 403),
    "openrouter 404": status_error(openai.NotFoundError, 404),
    "gemini 400 bad key": genai_errors.ClientError(400, {"error": {"message": "API key not valid"}}),
    "retried 401": wrapped_in_tenacity(status_error(openai.AuthenticationError, 401)),
    "missing key": ValueError("No Gemini API key found for job j1. Strict BYOK is enabled."),
}


class TestClassifier:
    @pytest.mark.parametrize("error", TRANSIENT.values(), ids=TRANSIENT.keys())
    def test_transient(self, error):
        assert is_transient(error)

    @pytest.mark.parametrize("error", PERMANENT.values(), ids=PERMANENT.keys())
    def test_permanent(self, error):
        assert not is_transient(error)

    def test_description_omits_provider_message(self):
        reason = describe_error(status_error(openai.AuthenticationError, 401))
        assert reason == "The AI provider rejected the request (HTTP 401). Check your API key and credit."

    def test_a_missing_file_is_not_blamed_on_the_ai_provider(self):
        missing = ClientError({"Error": {"Code": "404"}, "ResponseMetadata": {"HTTPStatusCode": 404}}, "GetObject")
        assert describe_error(wrapped_in_storage_error(missing)) == "File storage returned HTTP 404"


class FakeJobs:
    def __init__(self):
        self.jobs = {"j1": {"id": "j1", "status": "processing"}}

    def get_job(self, job_id):
        return self.jobs.get(job_id)

    def start(self, job_id, progress):
        self.jobs[job_id].update(status="processing", result=None)
        return True

    def update_progress(self, job_id, status, progress=None, details=None):
        self.jobs[job_id].update(status=status, result=details)

    def update_metadata(self, job_id, updates):
        self.jobs[job_id].setdefault("metadata", {}).update(updates)


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(worker.router)
    app.dependency_overrides[worker.verify_task_caller] = lambda: True
    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def jobs(monkeypatch):
    fake = FakeJobs()
    monkeypatch.setattr(task_runner, "get_job_service", lambda: fake)
    return fake


def failing_processor(error):
    class Processor:
        def __init__(self, **kwargs):
            pass

        async def process(self):
            raise error

    return Processor


INGEST = {"action": "ingest", "job_id": "j1", "file_key": "uploads/a.pdf"}
EXPORT = {"action": "prepare_export", "project_id": "p1"}
# cloud tasks counts retries from 0; the queue allows CLOUD_TASKS_MAX_ATTEMPTS deliveries
FIRST_ATTEMPT = {"X-CloudTasks-TaskRetryCount": "0"}
LAST_ATTEMPT = {"X-CloudTasks-TaskRetryCount": str(worker.settings.CLOUD_TASKS_MAX_ATTEMPTS - 1)}


class TestIngest:
    @pytest.mark.parametrize("error", TRANSIENT.values(), ids=TRANSIENT.keys())
    def test_transient_failure_returns_500(self, client, jobs, monkeypatch, error):
        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", failing_processor(error))
        res = client.post("/worker", json=INGEST, headers=FIRST_ATTEMPT)
        assert res.status_code == 500
        assert "provider said no" not in res.text
        assert jobs.jobs["j1"]["status"] == "processing"

    @pytest.mark.parametrize("error", PERMANENT.values(), ids=PERMANENT.keys())
    def test_permanent_failure_recorded_and_returns_200(self, client, jobs, monkeypatch, error):
        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", failing_processor(error))
        res = client.post("/worker", json=INGEST)
        assert res.status_code == 200
        assert res.json()["status"] == "failed"
        assert jobs.jobs["j1"]["status"] == "failed"
        assert jobs.jobs["j1"]["result"]["error"]

    def test_value_error_subclass_text_not_recorded(self, client, jobs, monkeypatch):
        try:
            Strict(count="sentinel-internal-value")
        except pydantic.ValidationError as e:
            error = e
        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", failing_processor(error))
        res = client.post("/worker", json=INGEST)
        assert res.status_code == 200
        assert "sentinel-internal-value" not in res.text
        assert jobs.jobs["j1"]["result"] == {"error": "ValidationError"}

    @pytest.mark.parametrize("headers", [LAST_ATTEMPT, {}], ids=["last attempt", "no header"])
    def test_transient_failure_with_no_retry_coming_is_recorded(self, client, jobs, monkeypatch, headers):
        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", failing_processor(TRANSIENT["openrouter 503"]))
        res = client.post("/worker", json=INGEST, headers=headers)
        assert res.status_code == 200
        assert jobs.jobs["j1"]["status"] == "failed"

    def test_processor_error_not_overwritten(self, client, jobs, monkeypatch):
        jobs.jobs["j1"].update(status="failed", result={"error": "specific reason"})
        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", failing_processor(ValueError("boom")))
        assert client.post("/worker", json=INGEST).status_code == 200
        assert jobs.jobs["j1"]["result"] == {"error": "specific reason"}


class TestExport:
    def test_transient_failure_returns_500(self, client, monkeypatch):
        monkeypatch.setattr(
            export_processor, "ExportProcessor", failing_processor(status_error(openai.RateLimitError, 429))
        )
        recorded = []
        monkeypatch.setattr(export_processor, "mark_export_failed", lambda *a: recorded.append(a))
        assert client.post("/worker", json=EXPORT, headers=FIRST_ATTEMPT).status_code == 500
        assert recorded == []

    @pytest.mark.parametrize("headers", [LAST_ATTEMPT, {}], ids=["last attempt", "no header"])
    def test_transient_failure_with_no_retry_coming_is_recorded(self, client, monkeypatch, headers):
        monkeypatch.setattr(
            export_processor, "ExportProcessor", failing_processor(status_error(openai.RateLimitError, 429))
        )
        recorded = []
        monkeypatch.setattr(export_processor, "mark_export_failed", lambda *a: recorded.append(a))
        res = client.post("/worker", json=EXPORT, headers=headers)
        assert res.status_code == 200
        assert recorded == [("p1", "Provider returned HTTP 429")]

    def test_permanent_failure_recorded_and_returns_200(self, client, monkeypatch):
        monkeypatch.setattr(
            export_processor, "ExportProcessor", failing_processor(status_error(openai.APIStatusError, 402))
        )
        recorded = []
        monkeypatch.setattr(export_processor, "mark_export_failed", lambda *a: recorded.append(a))
        res = client.post("/worker", json=EXPORT)
        assert res.status_code == 200
        reason = "The AI provider rejected the request (HTTP 402). Check your API key and credit."
        assert res.json() == {"status": "failed", "error": reason}
        assert recorded == [("p1", reason)]


class TestMalformedTask:
    def test_unknown_action_is_400(self, client):
        assert client.post("/worker", json={"action": "nope"}).status_code == 400


class TestRetryPending:
    @pytest.mark.parametrize(
        "header,expected",
        [("0", True), ("1", True), ("2", False), ("5", False), (None, False), ("junk", False)],
    )
    def test_only_attempts_before_the_last_expect_a_retry(self, header, expected):
        assert worker.settings.CLOUD_TASKS_MAX_ATTEMPTS == 3
        assert worker._retry_pending(header) is expected

    def test_processors_told_whether_a_retry_is_coming(self, client, jobs, monkeypatch):
        seen = []

        class Recording:
            def __init__(self, **kwargs):
                seen.append(kwargs["retry_pending"])

            async def process(self):
                return {}

        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", Recording)
        client.post("/worker", json=INGEST, headers=FIRST_ATTEMPT)
        client.post("/worker", json=INGEST, headers=LAST_ATTEMPT)
        client.post("/worker", json=INGEST)
        assert seen == [True, False, False]

    def test_export_told_which_attempt_it_is(self, client, monkeypatch):
        seen = []

        class Recording:
            def __init__(self, **kwargs):
                seen.append(kwargs["attempt"])

            async def process(self):
                return {}

        monkeypatch.setattr(export_processor, "ExportProcessor", Recording)
        client.post("/worker", json=EXPORT, headers=FIRST_ATTEMPT)
        client.post("/worker", json=EXPORT, headers=LAST_ATTEMPT)
        client.post("/worker", json=EXPORT, headers={"X-CloudTasks-TaskRetryCount": "junk"})
        assert seen == [0, worker.settings.CLOUD_TASKS_MAX_ATTEMPTS - 1, 0]


class FakeStorage:
    def __init__(self, error):
        self.error = error

    def download_file(self, key):
        raise self.error


class FakeIngestDB:
    def close(self):
        pass


def ingest_processor(monkeypatch, error, retry_pending):
    monkeypatch.setattr(ingestion_processor, "SessionLocal", FakeIngestDB)
    processor = object.__new__(ingestion_processor.IngestionProcessor)
    processor.job_id = "j1"
    processor.file_key = "uploads/a.pdf"
    processor.retry_pending = retry_pending
    processor.storage = FakeStorage(error)
    processor.jobs = FakeJobs()
    return processor


class TestIngestStatusDuringRetry:
    def test_transient_with_retry_coming_stays_processing(self, monkeypatch):
        processor = ingest_processor(monkeypatch, TRANSIENT["httpx read timeout"], retry_pending=True)
        with pytest.raises(httpx.ReadTimeout):
            asyncio.run(processor.process())
        job = processor.jobs.jobs["j1"]
        assert job["status"] == "processing"
        assert job["metadata"]["message"] == RETRYING_MESSAGE

    def test_transient_on_last_attempt_fails(self, monkeypatch):
        processor = ingest_processor(monkeypatch, TRANSIENT["httpx read timeout"], retry_pending=False)
        with pytest.raises(httpx.ReadTimeout):
            asyncio.run(processor.process())
        assert processor.jobs.jobs["j1"]["status"] == "failed"

    def test_permanent_fails_even_with_retry_coming(self, monkeypatch):
        processor = ingest_processor(monkeypatch, PERMANENT["openrouter 401 invalid key"], retry_pending=True)
        with pytest.raises(openai.AuthenticationError):
            asyncio.run(processor.process())
        assert processor.jobs.jobs["j1"]["status"] == "failed"

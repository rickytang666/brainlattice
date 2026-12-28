"""who may read, finalize, or claim another caller's jobs and projects."""
import asyncio
import uuid

import pytest
from fastapi import HTTPException

from core.auth import BYOK_FIELDS
from core.dependencies import UserContext
from core.errors import DAILY_QUOTA_MESSAGE, INGEST_FAILED_MESSAGE
from core.llm_key import LLMKey
from routers import ingest, project
from schemas.project import ProjectTransferRequest
from services import task_orchestrator
from test_project_deletion import FakeStorage


OWNER = "user_owner"
OTHER = "user_other"
ANON = str(uuid.uuid4())
LLM = LLMKey("anthropic", "new-key")
STORED_KEYS = {"llm_api_key": "l", "gemini_key": "g", "openai_key": "o", "openrouter_key": "r"}


class FakeJobs:
    def __init__(self, jobs=None):
        self.jobs = jobs or {}

    def get_job(self, job_id):
        return self.jobs.get(job_id)

    def create_job(self, job_id, job_type, metadata=None):
        self.jobs[job_id] = {"id": job_id, "type": job_type, "metadata": dict(metadata or {})}


class FakeQueue:
    def __init__(self):
        self.payloads = []

    def publish_task(self, destination_url, payload):
        self.payloads.append(payload)
        return "msg_1"


def ctx(user_id, anonymous=False, **keys):
    return UserContext(user_id=user_id, is_anonymous=anonymous, **keys)


@pytest.fixture
def jobs(monkeypatch):
    fake = FakeJobs(
        {"job_1": {"id": "job_1", "status": "failed", "metadata": {"user_id": OWNER, "s3_key": "k", **STORED_KEYS}}}
    )
    monkeypatch.setattr(ingest, "get_job_service", lambda: fake)
    return fake


@pytest.fixture(autouse=True)
def accept_any_key(monkeypatch):
    async def check(llm):
        return llm

    monkeypatch.setattr(ingest, "check_llm_key", check)


class TestJobStatus:
    def test_owner_reads_status_without_keys(self, jobs):
        job = asyncio.run(ingest.get_status("job_1", context=ctx(OWNER)))
        assert job["metadata"]["user_id"] == OWNER
        assert not set(BYOK_FIELDS) & set(job["metadata"])

    def test_other_user_gets_404(self, jobs):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(ingest.get_status("job_1", context=ctx(OTHER)))
        assert exc.value.status_code == 404

    @pytest.mark.parametrize("result", [{"error": "(psycopg2.OperationalError) host 10.0.0.4"}, {"error": None}, {}, None])
    def test_a_failure_shows_no_raw_error_text(self, jobs, result):
        jobs.jobs["job_1"]["result"] = result
        job = asyncio.run(ingest.get_status("job_1", context=ctx(OWNER)))
        assert job["result"] == {"error": INGEST_FAILED_MESSAGE}

    def test_a_failure_keeps_a_reason_we_wrote(self, jobs):
        jobs.jobs["job_1"]["result"] = {"error": DAILY_QUOTA_MESSAGE, "detail": "raw"}
        job = asyncio.run(ingest.get_status("job_1", context=ctx(OWNER)))
        assert job["result"] == {"error": DAILY_QUOTA_MESSAGE}

    def test_a_completed_result_is_returned_as_saved(self, jobs):
        result = {"graph_nodes": 3, "error": "x"}
        jobs.jobs["job_1"].update(status="completed", result=result)
        assert asyncio.run(ingest.get_status("job_1", context=ctx(OWNER)))["result"] == result

    @pytest.mark.parametrize("status", ["pending", "processing"])
    def test_a_job_that_runs_again_does_not_show_its_old_failure(self, jobs, status):
        jobs.jobs["job_1"].update(status=status, result={"error": "raw"})
        assert asyncio.run(ingest.get_status("job_1", context=ctx(OWNER)))["result"] is None

    def test_missing_job_gets_404(self, jobs):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(ingest.get_status("nope", context=ctx(OWNER)))
        assert exc.value.status_code == 404


class FakeQuery:
    def __init__(self, rows):
        self.rows = rows

    def filter(self, *_):
        return self

    def all(self):
        return self.rows


class FakeDb:
    def __init__(self, rows):
        self.rows = rows
        self.committed = False

    def query(self, _model):
        return FakeQuery(self.rows)

    def commit(self):
        self.committed = True

    def rollback(self):
        pass


class Row:
    def __init__(self, user_id):
        self.user_id = user_id


def transfer(source_id, target_id, caller, db=None):
    request = ProjectTransferRequest(source_id=source_id, target_id=target_id)
    return asyncio.run(project.transfer_projects(request, db=db or FakeDb([]), context=caller))


class TestProjectTransfer:
    def test_signed_in_caller_claims_anonymous_projects(self):
        db = FakeDb([Row(ANON), Row(ANON)])
        result = transfer(ANON, OWNER, ctx(OWNER), db)
        assert result.transferred_count == 2
        assert all(r.user_id == OWNER for r in db.rows)

    def test_anonymous_caller_rejected(self):
        with pytest.raises(HTTPException) as exc:
            transfer(str(uuid.uuid4()), ANON, ctx(ANON, anonymous=True))
        assert exc.value.status_code == 403

    def test_cannot_claim_for_someone_else(self):
        with pytest.raises(HTTPException) as exc:
            transfer(ANON, OTHER, ctx(OWNER))
        assert exc.value.status_code == 403

    def test_cannot_drain_a_real_account(self):
        with pytest.raises(HTTPException) as exc:
            transfer(OTHER, OWNER, ctx(OWNER))
        assert exc.value.status_code == 403


class Project:
    def __init__(self, user_id):
        self.id = uuid.uuid4()
        self.user_id = user_id
        self.status = "processing"
        self.project_metadata = {"s3_key": "k"}


class FakeProjectQuery:
    def __init__(self, project):
        self.project = project

    def filter(self, *_):
        return self

    def with_for_update(self):
        return self

    def first(self):
        return self.project


class FakeProjectDb:
    def __init__(self, project):
        self.project = project

    def query(self, _model):
        return FakeProjectQuery(self.project)

    def commit(self):
        pass

    def close(self):
        pass


class TestFinalizeUpload:
    @pytest.fixture
    def orchestrator(self, jobs, monkeypatch):
        monkeypatch.setattr(task_orchestrator, "get_storage_service", FakeStorage)
        monkeypatch.setattr(task_orchestrator, "get_job_service", lambda: jobs)
        queue = FakeQueue()
        monkeypatch.setattr(task_orchestrator, "get_queue_service", lambda: queue)
        monkeypatch.setattr(task_orchestrator.settings, "WORKER_PUBLIC_URL", "https://worker.invalid")
        return queue

    def finalize(self, monkeypatch, project, caller):
        monkeypatch.setattr("db.session.SessionLocal", lambda: FakeProjectDb(project))
        monkeypatch.setattr("sqlalchemy.orm.attributes.flag_modified", lambda *_: None)
        request = ingest.FinalizeUploadRequest(project_id=str(uuid.uuid4()), s3_key="k", filename="f.pdf")
        return asyncio.run(ingest.finalize_upload(background_tasks=None, request=request, context=caller))

    def test_owner_can_finalize(self, orchestrator, jobs, monkeypatch):
        owned = Project(OWNER)
        result = self.finalize(monkeypatch, owned, ctx(OWNER, llm=LLM))
        assert result["job_id"] in jobs.jobs
        assert LLM.api_key not in str(jobs.jobs) + str(owned.project_metadata) + str(result)
        assert orchestrator.payloads[0]["llm_provider"] == "anthropic"
        assert orchestrator.payloads[0]["llm_api_key"] == LLM.api_key

    def test_a_key_from_another_upload_is_rejected(self, orchestrator, jobs, monkeypatch):
        owned = Project(OWNER)
        owned.project_metadata = {"s3_key": "uploads/mine.pdf"}
        before = set(jobs.jobs)
        with pytest.raises(HTTPException) as exc:
            self.finalize(monkeypatch, owned, ctx(OWNER, llm=LLM))
        assert exc.value.status_code == 400
        assert set(jobs.jobs) == before

    @pytest.mark.parametrize("project", [Project(OTHER), None], ids=["other-user", "missing"])
    def test_non_owner_gets_404(self, orchestrator, monkeypatch, project):
        with pytest.raises(HTTPException) as exc:
            self.finalize(monkeypatch, project, ctx(OWNER, llm=LLM))
        assert exc.value.status_code == 404

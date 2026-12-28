"""finishing an upload checks the stored file's size before any job exists, and only ever touches the caller's own file."""
import asyncio
import threading
import uuid

import pytest
from botocore.exceptions import ClientError
from fastapi import HTTPException

from core.dependencies import UserContext
from db import models
from routers import ingest
from services import task_orchestrator
from services.job_service import PostgresJobService
from services.task_orchestrator import MAX_PDF_BYTES, TaskOrchestrator
from test_abandoned_uploads import Queue
from test_project_deletion import (  # noqa: F401 (engine, db and storage are fixtures)
    FakeStorage,
    USER,
    add_project,
    db,
    engine,
    pytestmark,
    storage,
    upload_key,
)
from test_task_dispatch import LLM
from test_unqueued_jobs import sessions  # noqa: F401 (a fixture)

TOO_LARGE = MAX_PDF_BYTES + 1


class SizedStorage(FakeStorage):
    def __init__(self):
        super().__init__()
        self.sizes = {}
        self.measured = []
        self.size_error = None

    def file_size(self, key):
        self.measured.append(key)
        if self.size_error:
            raise self.size_error
        return self.sizes.get(key)


@pytest.fixture
def files(sessions, monkeypatch):  # noqa: F811
    fake = SizedStorage()

    async def accept(llm):
        return llm

    monkeypatch.setattr(ingest, "check_llm_key", accept)
    monkeypatch.setattr(task_orchestrator, "get_storage_service", lambda: fake)
    monkeypatch.setattr(task_orchestrator, "get_job_service", PostgresJobService)
    monkeypatch.setattr(task_orchestrator, "get_queue_service", Queue)
    monkeypatch.setattr(task_orchestrator.settings, "WORKER_PUBLIC_URL", "https://worker.invalid")
    return fake


def start_upload(db, files, size, status="processing", **metadata):  # noqa: F811
    key = upload_key()
    if size is not None:
        files.sizes[key] = size
    return add_project(db, files, metadata={"s3_key": key, **metadata}, status=status), key


def finalize(project_id, key, user=USER):
    request = ingest.FinalizeUploadRequest(project_id=project_id, s3_key=key, filename="bio.pdf")
    context = UserContext(user_id=user, is_anonymous=False, llm=LLM)
    return ingest.finalize_upload(background_tasks=None, request=request, context=context)


def refusal(project_id, key, user=USER):
    with pytest.raises(HTTPException) as refused:
        asyncio.run(finalize(project_id, key, user))
    return refused.value


def saved(db, project_id):  # noqa: F811
    db.expire_all()
    project = db.get(models.Project, project_id)
    return project.status, project.project_metadata


def job_count(db):  # noqa: F811
    return db.query(models.Job).count()


@pytest.mark.parametrize("status", ["processing", "failed"])
def test_a_file_over_the_limit_is_refused_and_removed(db, files, status):  # noqa: F811
    project_id, key = start_upload(db, files, TOO_LARGE, status=status)

    error = refusal(project_id, key)

    assert (error.status_code, "over 25 MB" in error.detail) == (400, True)
    assert key not in files.keys
    assert saved(db, project_id) == ("failed", {"s3_key": key})
    assert job_count(db) == 0


def test_a_file_of_exactly_the_limit_is_processed(db, files):  # noqa: F811
    project_id, key = start_upload(db, files, MAX_PDF_BYTES)

    result = asyncio.run(finalize(project_id, key))

    assert key in files.keys
    assert saved(db, project_id) == ("processing", {"s3_key": key, "job_id": result["job_id"]})
    assert job_count(db) == 1


def test_a_file_over_the_limit_is_refused_even_when_it_cannot_be_removed(db, files):  # noqa: F811
    project_id, key = start_upload(db, files, TOO_LARGE)
    files.error = RuntimeError("storage is down")

    assert "over 25 MB" in refusal(project_id, key).detail
    assert saved(db, project_id)[0] == "failed"
    assert job_count(db) == 0


@pytest.mark.parametrize("status", ["processing", "complete"])
def test_a_project_that_already_has_a_job_keeps_its_file(db, files, status):  # noqa: F811
    project_id, key = start_upload(db, files, TOO_LARGE, status=status, job_id="job_1")

    assert "over 25 MB" in refusal(project_id, key).detail

    assert key in files.keys
    assert saved(db, project_id) == (status, {"s3_key": key, "job_id": "job_1"})
    assert job_count(db) == 0


def test_a_job_that_starts_during_the_size_check_keeps_its_file(db, files, monkeypatch):  # noqa: F811
    project_id, key = start_upload(db, files, MAX_PDF_BYTES)
    measure = files.file_size

    def replaced_after_another_finalize(key):
        monkeypatch.setattr(files, "file_size", measure)
        asyncio.run(finalize(project_id, key))
        return TOO_LARGE

    monkeypatch.setattr(files, "file_size", replaced_after_another_finalize)

    assert "over 25 MB" in refusal(project_id, key).detail

    assert key in files.keys
    assert saved(db, project_id)[0] == "processing"
    assert job_count(db) == 1


def test_a_project_deleted_during_the_size_check_is_reported_missing(db, files, monkeypatch):  # noqa: F811
    project_id, key = start_upload(db, files, TOO_LARGE)

    def deleted_meanwhile(key):
        db.query(models.Project).delete()
        db.commit()
        return TOO_LARGE

    monkeypatch.setattr(files, "file_size", deleted_meanwhile)

    error = refusal(project_id, key)

    assert (error.status_code, error.detail) == (404, "Project not found")
    assert job_count(db) == 0


def test_a_file_that_never_arrived_starts_no_job(db, files):  # noqa: F811
    project_id, key = start_upload(db, files, size=None)

    error = refusal(project_id, key)

    assert (error.status_code, "didn't arrive" in error.detail) == (400, True)
    assert saved(db, project_id) == ("processing", {"s3_key": key})
    assert job_count(db) == 0


def test_a_storage_failure_starts_no_job(db, files):  # noqa: F811
    project_id, key = start_upload(db, files, TOO_LARGE)
    files.size_error = ClientError({"Error": {"Code": "403"}, "ResponseMetadata": {"HTTPStatusCode": 403}}, "HeadObject")

    assert refusal(project_id, key).status_code == 500

    assert key in files.keys
    assert saved(db, project_id) == ("processing", {"s3_key": key})
    assert job_count(db) == 0


class TestSomeoneElsesUpload:
    """the caller must learn nothing about it: not its size, not that it exists"""

    @pytest.fixture
    def theirs(self, db, files):  # noqa: F811
        project_id, key = start_upload(db, files, TOO_LARGE)
        yield project_id, key
        assert files.measured == []
        assert key in files.keys
        assert saved(db, project_id) == ("processing", {"s3_key": key})
        assert job_count(db) == 0

    def test_their_project_looks_like_a_missing_one(self, theirs):
        project_id, key = theirs

        refused = refusal(project_id, key, user="someone-else")
        missing = refusal(str(uuid.uuid4()), key, user="someone-else")

        assert refused.status_code == 404
        assert (refused.status_code, refused.detail) == (missing.status_code, missing.detail)

    def test_their_file_cannot_be_named_for_my_project(self, db, files, theirs):  # noqa: F811
        mine, _ = start_upload(db, files, MAX_PDF_BYTES)

        assert refusal(mine, theirs[1]).status_code == 400
        assert saved(db, mine)[0] == "processing"

    def test_nor_for_a_project_from_before_keys_were_recorded(self, db, files, theirs):  # noqa: F811
        old = add_project(db, files, status="failed")

        assert refusal(old, theirs[1]).status_code == 400
        assert saved(db, old) == ("failed", {})


def recording_threads(method, threads):
    def recorded(*args):
        threads.append(threading.current_thread())
        return method(*args)

    return recorded


def test_the_size_check_leaves_the_event_loop_free(db, files, monkeypatch):  # noqa: F811
    project_id, key = start_upload(db, files, MAX_PDF_BYTES)
    threads = []
    monkeypatch.setattr(files, "file_size", recording_threads(files.file_size, threads))

    asyncio.run(finalize(project_id, key))

    assert len(threads) == 1 and threading.main_thread() not in threads


def test_a_refusal_leaves_the_event_loop_free(db, files, monkeypatch):  # noqa: F811
    project_id, key = start_upload(db, files, TOO_LARGE)
    threads = []
    # it waits when another request holds the project's row
    monkeypatch.setattr(TaskOrchestrator, "abandon_upload", recording_threads(TaskOrchestrator.abandon_upload, threads))
    monkeypatch.setattr(files, "delete_file", recording_threads(files.delete_file, threads))

    refusal(project_id, key)

    assert len(threads) == 2 and threading.main_thread() not in threads

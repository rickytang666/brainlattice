"""a project whose upload failed is marked failed right away, but one that is being processed is left alone."""
import asyncio
import threading
import uuid

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import attributes

from core.dependencies import UserContext
from db import models
from routers import ingest
from services import task_orchestrator
from services.job_service import PostgresJobService
from services.task_orchestrator import TaskOrchestrator
from test_project_deletion import (  # noqa: F401 (engine, db and storage are fixtures)
    FakeStorage,
    USER,
    add_project,
    db,
    delete,
    engine,
    pytestmark,
    storage,
    upload_key,
)
from test_task_dispatch import LLM
from test_unqueued_jobs import sessions  # noqa: F401 (a fixture)


class Queue:
    def publish_task(self, destination_url, payload):
        return "m1"


@pytest.fixture(autouse=True)
def services(sessions, monkeypatch):  # noqa: F811
    monkeypatch.setattr(task_orchestrator, "get_storage_service", FakeStorage)
    monkeypatch.setattr(task_orchestrator, "get_job_service", PostgresJobService)
    monkeypatch.setattr(task_orchestrator, "get_queue_service", Queue)
    monkeypatch.setattr(task_orchestrator.settings, "WORKER_PUBLIC_URL", "https://worker.invalid")


def abandon(project_id, user=USER):
    request = ingest.AbandonUploadRequest(project_id=project_id)
    return ingest.abandon_upload(request, context=UserContext(user_id=user, is_anonymous=False))


def status(db, project_id):  # noqa: F811
    db.expire_all()
    return db.get(models.Project, project_id).status


def finalize(project_id, key):
    asyncio.run(TaskOrchestrator().finalize_ingestion(project_id, key, "bio.pdf", LLM, user_id=USER))


def test_a_failed_upload_can_be_deleted_right_away(db, storage):  # noqa: F811
    project_id = add_project(db, storage, metadata={"s3_key": upload_key()}, status="processing")
    running = add_project(db, storage, metadata={"s3_key": upload_key()}, status="processing")

    abandon(project_id)

    assert status(db, project_id) == "failed"
    delete(db, project_id)
    # an upload that is still running stays protected
    assert status(db, running) == "processing"
    with pytest.raises(HTTPException, match="still processing"):
        delete(db, running)


def test_a_finalized_upload_is_left_alone(db, storage):  # noqa: F811
    key = upload_key()
    project_id = add_project(db, storage, metadata={"s3_key": key}, status="processing")
    finalize(project_id, key)

    abandon(project_id)

    assert status(db, project_id) == "processing"


def test_a_direct_upload_is_left_alone(db, storage):  # noqa: F811
    project_id = add_project(db, storage, job_key=upload_key(), status="processing", job_status="pending")
    abandon(project_id)
    assert status(db, project_id) == "processing"


def test_a_finalize_that_arrives_late_still_processes_the_file(db, storage):  # noqa: F811
    key = upload_key()
    project_id = add_project(db, storage, metadata={"s3_key": key}, status="processing")

    abandon(project_id)
    finalize(project_id, key)

    assert status(db, project_id) == "processing"


def test_an_abandon_in_the_middle_of_a_finalize_loses(db, storage, monkeypatch):  # noqa: F811
    key = upload_key()
    project_id = add_project(db, storage, metadata={"s3_key": key}, status="processing")
    abandoning = threading.Thread(target=abandon, args=(project_id,))
    mark_modified = attributes.flag_modified

    def abandon_before_the_commit(*args):
        mark_modified(*args)
        abandoning.start()
        abandoning.join(timeout=0.5)

    monkeypatch.setattr(attributes, "flag_modified", abandon_before_the_commit)
    finalize(project_id, key)
    abandoning.join()

    assert status(db, project_id) == "processing"


def test_a_complete_project_stays_complete(db, storage):  # noqa: F811
    project_id = add_project(db, storage)
    abandon(project_id)
    assert status(db, project_id) == "complete"


def test_only_the_owner_can_abandon_an_upload(db, storage):  # noqa: F811
    project_id = add_project(db, storage, status="processing")
    for target, user in ((project_id, "someone-else"), (str(uuid.uuid4()), USER)):
        with pytest.raises(HTTPException) as exc:
            abandon(target, user=user)
        assert exc.value.status_code == 404
    assert status(db, project_id) == "processing"

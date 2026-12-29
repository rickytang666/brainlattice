"""a job the queue refused is marked failed, but one a worker already started or finished is left alone."""

import asyncio

import pytest
from fastapi import BackgroundTasks, HTTPException
from google.api_core.exceptions import DeadlineExceeded
from sqlalchemy.orm import sessionmaker
from test_project_deletion import FakeStorage, engine, pytestmark  # noqa: F401 (engine is a fixture)
from test_task_dispatch import LLM

import db.session
from core.dependencies import UserContext
from db import models
from routers import export
from services import export_hold, export_processor, job_service, task_orchestrator
from services.job_service import PostgresJobService
from services.queue_service import QueueError
from services.task_orchestrator import QUEUE_FAILED_MESSAGE, TaskOrchestrator

FAILED = {"error": QUEUE_FAILED_MESSAGE}


@pytest.fixture
def sessions(engine, monkeypatch):
    sessions = sessionmaker(bind=engine)
    for module in (db.session, job_service, export_processor):
        monkeypatch.setattr(module, "SessionLocal", sessions)
    return sessions


@pytest.fixture
def refuse(sessions, monkeypatch):
    """makes publishing raise, after `worker_did` runs as a worker that got the task anyway"""

    def apply(worker_did=lambda payload: None):
        class Queue:
            def publish_task(self, destination_url, payload):
                worker_did(payload)
                raise QueueError("deadline exceeded") from DeadlineExceeded("deadline exceeded")

        monkeypatch.setattr(task_orchestrator, "get_storage_service", FakeStorage)
        monkeypatch.setattr(task_orchestrator, "get_job_service", PostgresJobService)
        monkeypatch.setattr(task_orchestrator, "get_queue_service", Queue)
        monkeypatch.setattr(task_orchestrator.settings, "WORKER_PUBLIC_URL", "https://worker.invalid")

    return apply


def add_project(sessions, status="processing", **metadata):
    with sessions() as session:
        project = models.Project(
            title="notes", status=status, user_id="u", project_metadata={"s3_key": "uploads/a.pdf", **metadata}
        )
        session.add(project)
        session.commit()
        return str(project.id)


def set_project(sessions, project_id, **values):
    with sessions() as session:
        session.query(models.Project).filter(models.Project.id == project_id).update(values)
        session.commit()


def saved(sessions, project_id):
    with sessions() as session:
        job = session.query(models.Job).one()
        return job.status, job.result, session.get(models.Project, project_id).status


def start(project_id):
    run = TaskOrchestrator().finalize_ingestion(project_id, "uploads/a.pdf", "notes.pdf", LLM, user_id="u")
    with pytest.raises(QueueError, match="deadline exceeded"):
        asyncio.run(run)


def test_an_ingest_that_cannot_be_queued_is_marked_failed(sessions, refuse):
    refuse()
    project_id = add_project(sessions)
    start(project_id)
    assert saved(sessions, project_id) == ("failed", FAILED, "failed")


def test_a_refused_second_finalize_leaves_a_complete_project_open(sessions, refuse):
    refuse()
    project_id = add_project(sessions, status="complete")
    start(project_id)
    assert saved(sessions, project_id) == ("failed", FAILED, "complete")


@pytest.mark.parametrize("job_status,project_status", [("processing", "processing"), ("completed", "complete")])
def test_an_ingest_a_worker_got_anyway_is_left_alone(sessions, refuse, job_status, project_status):
    project_id = add_project(sessions)

    def worker_did(payload):
        PostgresJobService().update_progress(payload["job_id"], job_status)
        set_project(sessions, project_id, status=project_status)

    refuse(worker_did)
    start(project_id)
    assert saved(sessions, project_id) == (job_status, None, project_status)


@pytest.mark.parametrize(
    "worker_status,expected", [(None, "failed"), ("generating", "generating"), ("complete", "complete")]
)
def test_an_export_is_marked_failed_only_if_no_worker_started_it(sessions, refuse, worker_status, expected):
    project_id = add_project(sessions, status="complete")

    def worker_did(payload):
        if worker_status:
            set_project(sessions, project_id, project_metadata={"export": {"status": worker_status}})

    refuse(worker_did)
    context = UserContext(user_id="u", is_anonymous=False, llm=LLM)
    with sessions() as session:
        with pytest.raises(HTTPException) as exc:
            asyncio.run(export.trigger_obsidian_export(project_id, BackgroundTasks(), db=session, context=context))
        assert exc.value.status_code == 503
        assert exc.value.detail == "Export trigger failed: A dependency is unavailable. Try again shortly."
        # the hold is free again, so the user can retry at once
        assert export_hold.acquire(session, project_id)

    with sessions() as session:
        saved_export = session.get(models.Project, project_id).project_metadata["export"]
    assert saved_export["status"] == expected
    assert saved_export.get("error") == (QUEUE_FAILED_MESSAGE if expected == "failed" else None)

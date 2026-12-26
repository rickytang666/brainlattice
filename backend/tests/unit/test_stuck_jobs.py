"""the background cleanup fails work whose worker died, and leaves slow or finished work alone."""
import asyncio
import queue
import threading
import time
import uuid
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

import main
from core.dependencies import UserContext, get_user_context
from db import models
from db.session import get_db
from services import export_hold, job_service, stuck_jobs, task_orchestrator
from services.job_service import LocalJobService, PostgresJobService
from services.stuck_jobs import EXPORT_STOPPED_MESSAGE, INGEST_STOPPED_MESSAGE, fail_stuck_jobs
from services.task_orchestrator import TaskOrchestrator
from test_job_logs import entries  # noqa: F401 (a fixture)
from test_project_deletion import FakeStorage, engine, pytestmark as needs_postgres  # noqa: F401 (engine is a fixture)
from test_task_dispatch import LLM

LONG_AGO, SLOW = 46, 44  # minutes since the last saved change


@pytest.fixture
def sessions(engine, monkeypatch):  # noqa: F811
    sessions = sessionmaker(bind=engine)
    for module in (stuck_jobs, job_service):
        monkeypatch.setattr(module, "SessionLocal", sessions)
    return sessions


def age(sessions, model, row_id, minutes):
    with sessions() as db:
        # raw sql, since the orm would set updated_at to now
        db.execute(
            text(f"update {model.__tablename__} set updated_at = now() - make_interval(mins => :m) where id = :id"),
            {"m": minutes, "id": row_id},
        )
        db.commit()


def add_project(sessions, idle, status="processing", export=None):
    project_id = str(uuid.uuid4())
    with sessions() as db:
        metadata = {"s3_key": "uploads/a.pdf", **({"export": export} if export else {})}
        db.add(models.Project(id=project_id, title="notes", status=status, project_metadata=metadata))
        db.commit()
    age(sessions, models.Project, project_id, idle)
    return project_id


def add_job(sessions, project_id, idle, status="processing"):
    job_id = str(uuid.uuid4())
    with sessions() as db:
        db.add(models.Job(id=job_id, job_type="ingest_pdf", status=status, job_metadata={"project_id": project_id}))
        db.commit()
    age(sessions, models.Job, job_id, idle)
    return job_id


def hold(sessions, project_id, ended_minutes_ago):
    with sessions() as db:
        db.query(models.Project).filter(models.Project.id == project_id).update({
            "export_hold_token": "queued",
            "export_hold_until": func.now() - timedelta(minutes=ended_minutes_ago),
        })
        db.commit()


def job_state(sessions, job_id):
    with sessions() as db:
        job = db.get(models.Job, job_id)
        return job.status, job.result


def project_state(sessions, project_id):
    with sessions() as db:
        project = db.get(models.Project, project_id)
        return project.status, project.project_metadata


def failures(entries):  # noqa: F811
    return [e for e in entries() if e.get("event") == "job_failed"]


@needs_postgres
class TestIngest:
    @pytest.mark.parametrize("status", ["pending", "processing"])
    def test_a_stuck_one_fails_the_job_and_the_project(self, sessions, entries, status):  # noqa: F811
        project_id = add_project(sessions, idle=LONG_AGO)
        job_id = add_job(sessions, project_id, idle=LONG_AGO, status=status)

        assert fail_stuck_jobs() == {"ingests": 1, "exports": 0, "projects": 1}

        assert job_state(sessions, job_id) == ("failed", {"error": INGEST_STOPPED_MESSAGE})
        assert project_state(sessions, project_id)[0] == "failed"
        [failure] = failures(entries)
        assert (failure["severity"], failure["job_id"], failure["project_id"]) == ("ERROR", job_id, project_id)
        assert failure["stack_trace"].startswith("Traceback")

    def test_a_slow_one_is_left_alone(self, sessions, entries):  # noqa: F811
        # the project row isn't touched while a job runs, so only the job shows that it's alive
        project_id = add_project(sessions, idle=LONG_AGO)
        job_id = add_job(sessions, project_id, idle=SLOW)

        assert fail_stuck_jobs() == {"ingests": 0, "exports": 0, "projects": 0}

        assert job_state(sessions, job_id) == ("processing", None)
        assert project_state(sessions, project_id)[0] == "processing"
        assert failures(entries) == []

    def test_a_new_attempt_counts_as_progress_even_at_the_same_step(self, sessions):
        project_id = add_project(sessions, idle=LONG_AGO)
        job_id = add_job(sessions, project_id, idle=LONG_AGO)
        PostgresJobService().update_progress(job_id, "processing", 0)

        assert fail_stuck_jobs()["ingests"] == 0

    def test_finished_ones_are_left_alone(self, sessions):
        project_id = add_project(sessions, idle=LONG_AGO, status="complete")
        job_id = add_job(sessions, project_id, idle=LONG_AGO, status="completed")

        assert fail_stuck_jobs() == {"ingests": 0, "exports": 0, "projects": 0}
        assert job_state(sessions, job_id)[0] == "completed"

    def test_a_stuck_retry_leaves_its_complete_project_open(self, sessions):
        project_id = add_project(sessions, idle=LONG_AGO, status="complete")
        job_id = add_job(sessions, project_id, idle=LONG_AGO)

        fail_stuck_jobs()

        assert job_state(sessions, job_id)[0] == "failed"
        assert project_state(sessions, project_id)[0] == "complete"

    def test_a_project_with_another_live_job_keeps_processing(self, sessions):
        project_id = add_project(sessions, idle=LONG_AGO)
        add_job(sessions, project_id, idle=LONG_AGO)
        add_job(sessions, project_id, idle=1)

        assert fail_stuck_jobs() == {"ingests": 1, "exports": 0, "projects": 0}
        assert project_state(sessions, project_id)[0] == "processing"

    def test_renaming_the_project_does_not_hide_its_dead_job(self, sessions):
        project_id = add_project(sessions, idle=0)
        add_job(sessions, project_id, idle=LONG_AGO)

        assert fail_stuck_jobs() == {"ingests": 1, "exports": 0, "projects": 1}
        assert project_state(sessions, project_id)[0] == "failed"

    def test_an_abandoned_upload_fails_the_project_without_a_job_failure(self, sessions, entries):  # noqa: F811
        project_id = add_project(sessions, idle=LONG_AGO)
        uploading = add_project(sessions, idle=1)

        assert fail_stuck_jobs()["projects"] == 1

        assert project_state(sessions, project_id)[0] == "failed"
        assert project_state(sessions, uploading)[0] == "processing"
        assert failures(entries) == []
        assert any(e["severity"] == "WARNING" and project_id in e["message"] for e in entries())

    def test_an_upload_finished_after_the_cleanup_shows_as_processing(self, sessions, monkeypatch):
        class Queue:
            def publish_task(self, destination_url, payload):
                return "queued"

        monkeypatch.setattr("db.session.SessionLocal", sessions)
        monkeypatch.setattr(task_orchestrator, "get_storage_service", FakeStorage)
        monkeypatch.setattr(task_orchestrator, "get_job_service", PostgresJobService)
        monkeypatch.setattr(task_orchestrator, "get_queue_service", Queue)
        monkeypatch.setattr(task_orchestrator.settings, "WORKER_PUBLIC_URL", "https://worker.invalid")
        project_id = add_project(sessions, idle=LONG_AGO)
        fail_stuck_jobs()

        # uppercase, which the cleanup must still match to the project
        finalize = TaskOrchestrator().finalize_ingestion(project_id.upper(), "uploads/a.pdf", "notes.pdf", LLM)
        asyncio.run(finalize)
        assert project_state(sessions, project_id)[0] == "processing"

        age(sessions, models.Project, project_id, LONG_AGO)
        assert fail_stuck_jobs() == {"ingests": 0, "exports": 0, "projects": 0}


@needs_postgres
class TestExport:
    @pytest.mark.parametrize("status", ["pending", "generating"])
    def test_a_stuck_one_is_marked_failed(self, sessions, entries, status):  # noqa: F811
        export = {"status": status, "progress": 40, "retrying": True, "note_failures": {"atp": {"attempts": 1}}}
        project_id = add_project(sessions, idle=LONG_AGO, status="complete", export=export)

        assert fail_stuck_jobs() == {"ingests": 0, "exports": 1, "projects": 0}

        project_status, metadata = project_state(sessions, project_id)
        assert project_status == "complete"
        assert metadata == {
            "s3_key": "uploads/a.pdf",
            "export": {**export, "status": "failed", "error": EXPORT_STOPPED_MESSAGE, "retrying": False},
        }
        [failure] = failures(entries)
        assert (failure["action"], failure["project_id"]) == ("prepare_export", project_id)

    def test_a_running_one_is_left_alone(self, sessions):
        project_id = add_project(sessions, idle=0, status="complete", export={"status": "generating"})
        with sessions() as db:
            export_hold.acquire(db, project_id)
        age(sessions, models.Project, project_id, LONG_AGO)

        assert fail_stuck_jobs()["exports"] == 0
        assert project_state(sessions, project_id)[1]["export"] == {"status": "generating"}

    def test_renaming_the_project_does_not_hide_its_dead_export(self, sessions):
        project_id = add_project(sessions, idle=0, status="complete", export={"status": "generating"})
        hold(sessions, project_id, ended_minutes_ago=LONG_AGO)

        assert fail_stuck_jobs()["exports"] == 1

    def test_a_late_delivery_cannot_restart_one_marked_failed(self, sessions):
        project_id = add_project(sessions, idle=0, status="complete", export={"status": "pending"})
        hold(sessions, project_id, ended_minutes_ago=LONG_AGO)

        fail_stuck_jobs()

        with sessions() as db:
            assert export_hold.acquire(db, project_id, "queued") is None

    @pytest.mark.parametrize("status", ["complete", "failed"])
    def test_finished_ones_are_left_alone(self, sessions, status):
        add_project(sessions, idle=LONG_AGO, status="complete", export={"status": status})
        assert fail_stuck_jobs()["exports"] == 0


@needs_postgres
def test_a_paused_check_lets_go_of_its_rows(sessions, monkeypatch):
    project_id = add_project(sessions, idle=LONG_AGO)
    job_id = add_job(sessions, project_id, idle=LONG_AGO)
    monkeypatch.setattr(stuck_jobs, "PAUSED_CHECK_LIMIT", "100ms")
    # stops after the job rows are locked, like a server that lost its cpu
    monkeypatch.setattr(stuck_jobs, "_fail_projects", lambda db, _: time.sleep(0.5) or set())

    with pytest.raises(OperationalError):
        fail_stuck_jobs()

    assert job_state(sessions, job_id) == ("processing", None)


class TestBackgroundCheck:
    @pytest.fixture(autouse=True)
    def fresh(self, monkeypatch):
        monkeypatch.setattr(stuck_jobs, "_next_check", 0.0)
        monkeypatch.setattr(stuck_jobs.settings, "CLOUD_TASKS_QUEUE", "jobs")

    @pytest.fixture
    def checks(self, monkeypatch):
        """starts a check that hangs until released, and collects the ones that ran"""
        ran, release = queue.Queue(), threading.Event()

        def check():
            ran.put(threading.current_thread())
            release.wait(5)

        monkeypatch.setattr(stuck_jobs, "fail_stuck_jobs", check)
        yield ran
        release.set()

    @pytest.mark.parametrize(
        "path", ["/api/projects/list", "/api/ingest/status/j1", "/api/project/p1/export/status"]
    )
    def test_asking_for_progress_starts_one_without_waiting_for_it(self, checks, monkeypatch, path):
        # no rows, so each route answers from an empty database
        class NoRows:
            def __getattr__(self, name):
                return lambda *args: [] if name == "all" else None if name == "first" else self

        monkeypatch.setitem(main.app.dependency_overrides, get_db, NoRows)
        monkeypatch.setitem(
            main.app.dependency_overrides, get_user_context, lambda: UserContext(user_id="u", is_anonymous=False)
        )
        monkeypatch.setattr("routers.ingest.get_job_service", LocalJobService)
        monkeypatch.setattr("routers.project.get_job_service", LocalJobService)

        client = TestClient(main.app)
        started = time.monotonic()
        statuses = [client.get(path).status_code for _ in range(2)]

        # both were answered at once while the check was still hanging
        assert set(statuses) <= {200, 404}
        assert time.monotonic() - started < 1
        assert checks.get(timeout=5).is_alive()

    def test_runs_at_most_once_per_interval(self, checks, monkeypatch):
        for _ in range(3):
            stuck_jobs.check_in_background()
        checks.get(timeout=5)
        assert checks.empty()

        monkeypatch.setattr(stuck_jobs, "_next_check", time.monotonic() - 1)
        stuck_jobs.check_in_background()
        checks.get(timeout=5)

    def test_does_not_run_without_a_queue(self, checks, monkeypatch):
        monkeypatch.setattr(stuck_jobs.settings, "CLOUD_TASKS_QUEUE", None)
        stuck_jobs.check_in_background()
        assert stuck_jobs._next_check == 0.0
        assert checks.empty()

    def test_a_thread_that_cannot_start_does_not_break_the_request(self, monkeypatch):
        def refuse(self):
            raise RuntimeError("can't start new thread")

        monkeypatch.setattr(threading.Thread, "start", refuse)
        stuck_jobs.check_in_background()

    def test_a_failed_check_only_logs_a_warning(self, entries, monkeypatch):  # noqa: F811
        def broken():
            raise RuntimeError("database is down")

        monkeypatch.setattr(stuck_jobs, "fail_stuck_jobs", broken)
        stuck_jobs._check()
        assert [e["severity"] for e in entries()] == ["WARNING"]

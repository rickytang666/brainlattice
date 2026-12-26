"""deleting a project removes its pdf, its vault zip and its job records, or leaves it whole to delete again."""
import asyncio
import os
import time
import uuid

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

import core.logger  # noqa: F401  registers logger.success, which the upload calls
from core.dependencies import UserContext
from core.llm_key import LLMKey
from db import models
from routers import project as project_routes
from services import export_hold, project_deletion, task_orchestrator
from services.storage_service import export_key

TEST_DB = os.environ.get("MIGRATE_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not TEST_DB, reason="MIGRATE_TEST_DATABASE_URL not set")

USER = "u"


def upload_key(ext=".pdf"):
    return f"uploads/{uuid.uuid4()}{ext}"


class FakeStorage:
    def __init__(self, keys=()):
        self.keys = set(keys)
        self.error = None

    def upload_file(self, content, key):
        self.keys.add(key)

    def get_upload_url(self, key):
        return f"https://storage.invalid/{key}"

    def delete_file(self, key):
        if self.error:
            raise self.error
        self.keys.discard(key)


@pytest.fixture
def engine():
    schema = f"deletion_test_{uuid.uuid4().hex[:8]}"
    engine = create_engine(TEST_DB, connect_args={"options": f"-csearch_path={schema}"})
    with engine.begin() as conn:
        conn.execute(text(f"create schema {schema}"))
    models.Base.metadata.create_all(engine, tables=[m.__table__ for m in (models.Project, models.File, models.Job)])
    yield engine
    with engine.begin() as conn:
        conn.execute(text(f"drop schema {schema} cascade"))
    engine.dispose()


@pytest.fixture
def db(engine):
    with Session(engine) as session:
        yield session


@pytest.fixture
def storage(monkeypatch):
    fake = FakeStorage()
    monkeypatch.setattr(project_deletion, "get_storage_service", lambda: fake)
    return fake


def add_project(db, storage, file_key=None, job_key=None, metadata=None, status="complete", job_status="completed"):
    project = models.Project(title="bio", user_id=USER, status=status, project_metadata=metadata or {})
    db.add(project)
    db.flush()
    if file_key:
        db.add(models.File(project_id=project.id, filename="bio.pdf", s3_path=file_key))
    if job_key:
        db.add(models.Job(
            id=str(uuid.uuid4()),
            job_type="ingest_pdf",
            status=job_status,
            job_metadata={"project_id": str(project.id), "s3_key": job_key},
        ))
    db.commit()
    storage.keys |= {f"exports/{project.id}.zip", *filter(None, (file_key, job_key, (metadata or {}).get("s3_key")))}
    return str(project.id)


def delete(db, project_id, user=USER):
    return project_routes.delete_project(project_id, db=db, context=UserContext(user_id=user, is_anonymous=False))


def counts(db):
    return tuple(db.query(m).count() for m in (models.Project, models.File, models.Job))


def test_removes_every_file_job_and_row_of_only_that_project(db, storage, caplog):
    key = upload_key()
    doomed = add_project(db, storage, file_key=key, job_key=key)
    other_key = upload_key()
    other = add_project(db, storage, file_key=other_key, job_key=other_key)

    with caplog.at_level("INFO"):
        delete(db, doomed)

    assert storage.keys == {other_key, f"exports/{other}.zip"}
    assert counts(db) == (1, 1, 1)
    assert f"deleted project {doomed}" in caplog.messages


@pytest.mark.parametrize("where", ["file_key", "job_key", "metadata"])
def test_finds_the_pdf_wherever_its_key_was_recorded(db, storage, where):
    # an extension comes from the user's filename, so it can hold spaces and brackets
    key = upload_key(".pdf (1)")
    project_id = add_project(db, storage, status="failed", **{where: {"s3_key": key} if where == "metadata" else key})

    delete(db, project_id)

    assert storage.keys == set()


@pytest.mark.parametrize("start", ["request", "direct"])
def test_a_new_upload_records_its_key_on_the_project(engine, db, storage, monkeypatch, start):
    monkeypatch.setattr("db.session.SessionLocal", lambda: Session(engine))
    monkeypatch.setattr(task_orchestrator, "get_storage_service", lambda: storage)

    class NoJobs:
        def create_job(self, **_):
            raise RuntimeError("jobs unavailable")

    monkeypatch.setattr(task_orchestrator, "get_job_service", NoJobs)
    monkeypatch.setattr(task_orchestrator, "get_queue_service", lambda: None)
    orchestrator = task_orchestrator.TaskOrchestrator()

    if start == "request":
        key = asyncio.run(orchestrator.request_ingestion("bio.pdf", user_id=USER))["s3_key"]
        storage.keys.add(key)
    else:
        with pytest.raises(RuntimeError):
            asyncio.run(orchestrator.init_ingestion("bio.pdf", b"%PDF", LLMKey("anthropic", "k"), user_id=USER))
    assert len(storage.keys) == 1

    project = db.query(models.Project).one()
    project.status = "failed"
    db.commit()
    delete(db, str(project.id))

    assert storage.keys == set()


@pytest.mark.parametrize("key", ["exports/someone-else.zip", "uploads/../secrets", "uploads/", "/etc/passwd"])
def test_leaves_a_key_we_never_made_alone(db, storage, key):
    project_id = add_project(db, storage, file_key=key)

    delete(db, project_id)

    assert storage.keys == {key}


def test_is_refused_while_an_export_runs(db, storage):
    key = upload_key()
    project_id = add_project(db, storage, file_key=key, job_key=key)
    before = set(storage.keys)
    hold = export_hold.acquire(db, project_id)

    with pytest.raises(HTTPException) as exc:
        delete(db, project_id)

    assert exc.value.status_code == 400
    assert "exported" in exc.value.detail
    assert storage.keys == before
    assert counts(db) == (1, 1, 1)

    export_hold.release(db, project_id, hold)
    delete(db, project_id)
    assert storage.keys == set()


def test_no_export_can_start_while_files_are_being_deleted(db, storage, monkeypatch):
    project_id = add_project(db, storage)
    attempts = []
    monkeypatch.setattr(storage, "delete_file", lambda key: attempts.append(export_hold.acquire(db, project_id)))

    delete(db, project_id)

    assert attempts == [None]


def age(db, model, minutes):
    old = text(f"now() - interval '{minutes} minutes'")
    db.query(model).update({model.created_at: old, model.updated_at: old}, synchronize_session=False)
    db.commit()


# a retried ingest runs with its project still "failed"
@pytest.mark.parametrize("project_status, job_status", [("processing", "processing"), ("failed", "pending")])
def test_is_refused_while_ingest_runs(db, storage, project_status, job_status):
    project_id = add_project(db, storage, job_key=upload_key(), status=project_status, job_status=job_status)
    before = set(storage.keys)

    with pytest.raises(HTTPException) as exc:
        delete(db, project_id)

    assert exc.value.status_code == 400
    assert "processing" in exc.value.detail
    assert storage.keys == before


def test_an_upload_is_protected_only_until_it_looks_abandoned(db, storage):
    project_id = add_project(db, storage, metadata={"s3_key": upload_key()}, status="processing")
    with pytest.raises(HTTPException):
        delete(db, project_id)

    age(db, models.Project, minutes=11)
    delete(db, project_id)

    assert storage.keys == set()


def test_a_dead_workers_project_can_be_deleted(db, storage):
    metadata = {"job_id": "any"}
    project_id = add_project(
        db, storage, job_key=upload_key(), metadata=metadata, status="processing", job_status="processing"
    )
    age(db, models.Job, minutes=31)

    delete(db, project_id)

    assert storage.keys == set()


def test_the_hold_outlives_a_storage_call_longer_than_it(engine, db, storage, monkeypatch):
    project_id = add_project(db, storage)
    monkeypatch.setattr(export_hold, "RENEW_SECONDS", 0.01)
    monkeypatch.setattr(export_hold, "HOLD_SECONDS", 0.2)
    monkeypatch.setattr(export_hold, "SessionLocal", lambda: Session(engine))
    attempts = []

    def slow_delete(key):
        time.sleep(0.5)
        with Session(engine) as other:
            attempts.append(export_hold.acquire(other, project_id))

    monkeypatch.setattr(storage, "delete_file", slow_delete)
    delete(db, project_id)

    assert attempts == [None]
    assert counts(db) == (0, 0, 0)


def test_the_zip_is_found_however_the_export_spelled_the_id():
    project_id = uuid.uuid4()
    assert export_key(str(project_id).upper()) == export_key(project_id) == f"exports/{project_id}.zip"


def test_a_storage_failure_keeps_the_project_so_it_can_be_deleted_again(db, storage):
    key = upload_key()
    project_id = add_project(db, storage, file_key=key, job_key=key)
    storage.error = ConnectionError("r2 unreachable")

    with pytest.raises(HTTPException) as exc:
        delete(db, project_id)

    assert exc.value.status_code == 503
    assert counts(db) == (1, 1, 1)

    storage.error = None
    delete(db, project_id)
    assert storage.keys == set()
    assert counts(db) == (0, 0, 0)


def test_another_users_project_is_not_found(db, storage):
    project_id = add_project(db, storage, file_key=upload_key())
    before = set(storage.keys)

    with pytest.raises(HTTPException) as exc:
        delete(db, project_id, user="someone else")

    assert exc.value.status_code == 404
    assert storage.keys == before

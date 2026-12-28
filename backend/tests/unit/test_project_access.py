"""every route that takes a project id answers 404 for a project that belongs to someone else."""

import asyncio
import inspect
import os
import uuid

import pytest
from fastapi import BackgroundTasks, HTTPException
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from core.dependencies import UserContext
from db import models
from routers import export as export_routes
from routers import project as project_routes
from schemas.project import UpdateTitleRequest
from services import stuck_jobs

TEST_DB = os.environ.get("MIGRATE_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not TEST_DB, reason="MIGRATE_TEST_DATABASE_URL not set")

OWNER, STRANGER = "owner", "stranger"

ROUTES = [
    (project_routes.update_title, {"request": UpdateTitleRequest(title="mine now")}, "Not found"),
    (project_routes.delete_project, {}, "Not found"),
    (project_routes.get_project_graph, {}, "Project not found or unauthorized"),
    (project_routes.get_node_note, {"concept_id": "stroma", "regenerate": False}, "Project not found or unauthorized"),
    (export_routes.trigger_obsidian_export, {"background_tasks": BackgroundTasks()}, "Project not found"),
    (export_routes.get_export_status, {}, "Project not found"),
    (export_routes.download_obsidian_export, {}, "Project not found"),
]


@pytest.fixture
def db(monkeypatch):
    # its background thread would use the app's own database session
    monkeypatch.setattr(stuck_jobs, "check_in_background", lambda: None)
    schema = f"access_test_{uuid.uuid4().hex[:8]}"
    engine = create_engine(TEST_DB, connect_args={"options": f"-csearch_path={schema}"})
    with engine.begin() as conn:
        conn.execute(text(f"create schema {schema}"))
    models.Base.metadata.create_all(
        engine, tables=[m.__table__ for m in (models.Project, models.File, models.Job, models.GraphNode)]
    )
    with Session(engine) as session:
        yield session
    with engine.begin() as conn:
        conn.execute(text(f"drop schema {schema} cascade"))
    engine.dispose()


@pytest.mark.parametrize(("route", "args", "message"), ROUTES, ids=[r[0].__name__ for r in ROUTES])
def test_another_users_project_is_not_found(db, route, args, message):
    project = models.Project(title="bio", user_id=OWNER, status="complete", project_metadata={})
    db.add(project)
    db.commit()

    with pytest.raises(HTTPException) as refused:
        reply = route(
            project_id=str(project.id), db=db, context=UserContext(user_id=STRANGER, is_anonymous=False), **args
        )
        if inspect.isawaitable(reply):
            asyncio.run(reply)

    assert (refused.value.status_code, refused.value.detail) == (404, message)
    db.refresh(project)
    assert project.title == "bio"

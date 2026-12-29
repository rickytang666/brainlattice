"""whatever goes wrong in a route, the client gets a status and a short message, never a crash or raw error text."""

import uuid

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import main
from core.dependencies import UserContext, get_user_context
from core.llm_key import LLMKey
from db.session import get_db
from routers import ingest
from services import task_orchestrator

USER = "user_owner"
PROJECT = f"/api/project/{uuid.uuid4()}"
TRANSFER = {"source_id": str(uuid.uuid4()), "target_id": USER}
FINALIZE = {"project_id": str(uuid.uuid4()), "s3_key": "uploads/a.pdf", "filename": "a.pdf"}

# method, path, body, how its message starts, and how often it rolls the request's session back
ROUTES = [
    ("GET", "/api/whoami", None, "Whoami failed", 0),
    ("GET", "/api/projects/list", None, "List failed", 0),
    ("PATCH", f"{PROJECT}/title", {"title": "bio"}, "Update failed", 1),
    ("DELETE", PROJECT, None, "Delete failed", 1),
    ("GET", f"{PROJECT}/graph", None, "Graph get failed", 0),
    ("GET", f"{PROJECT}/node/stroma/note", None, "Note generation failed", 1),
    ("POST", "/api/project/transfer", TRANSFER, "Transfer failed", 1),
    ("POST", f"{PROJECT}/export/obsidian", None, "Export trigger failed", 1),
    ("GET", f"{PROJECT}/export/status", None, "Status failed", 0),
    ("GET", f"{PROJECT}/export/download", None, "Download failed", 0),
    ("POST", "/api/ingest/request-upload", {"filename": "a.pdf"}, "Upload request failed", 0),
    ("POST", "/api/ingest/finalize-upload", FINALIZE, "Finalize failed", 0),
    ("POST", "/api/ingest/abandon-upload", {"project_id": FINALIZE["project_id"]}, "Abandon upload failed", 0),
]


class BrokenDB:
    def __init__(self, error):
        self.error = error
        self.rollbacks = 0

    def query(self, *entities):
        raise self.error

    def rollback(self):
        self.rollbacks += 1


@pytest.fixture
def call(monkeypatch):
    """sends the request with every route's first step raising `error`; returns the reply and the rollback count"""

    def send(method, path, body, error):
        db = BrokenDB(error)

        def fail(*args, **kwargs):
            raise error

        context = UserContext(user_id=USER, is_anonymous=False, llm=LLMKey("openrouter", "k"))
        monkeypatch.setitem(main.app.dependency_overrides, get_db, lambda: db)
        monkeypatch.setitem(main.app.dependency_overrides, get_user_context, lambda: context)
        monkeypatch.setattr(ingest, "check_llm_key", fail)
        monkeypatch.setattr(task_orchestrator, "TaskOrchestrator", fail)
        client = TestClient(main.app, raise_server_exceptions=False)
        return client.request(method, path, json=body), db.rollbacks

    return send


@pytest.mark.parametrize("method,path,body,failed,rollbacks", ROUTES, ids=[route[3] for route in ROUTES])
class TestEveryRoute:
    def test_a_bug_is_a_500_without_its_text(self, call, method, path, body, failed, rollbacks):
        response, rolled_back = call(method, path, body, KeyError("internal"))
        assert (response.status_code, response.json()) == (500, {"detail": failed})
        assert rolled_back == rollbacks

    def test_an_unreachable_dependency_is_a_503(self, call, method, path, body, failed, rollbacks):
        response, rolled_back = call(method, path, body, TimeoutError())
        detail = f"{failed}: A dependency is unavailable. Try again shortly."
        assert (response.status_code, response.json()) == (503, {"detail": detail})
        assert rolled_back == rollbacks

    def test_a_404_stays_as_it_is(self, call, method, path, body, failed, rollbacks):
        response, rolled_back = call(method, path, body, HTTPException(status_code=404, detail="Not here"))
        assert (response.status_code, response.json()) == (404, {"detail": "Not here"})
        assert rolled_back == rollbacks


@pytest.mark.parametrize("route", ROUTES[-2:], ids=["finalize", "abandon"])
def test_a_missing_project_is_a_404(call, route):
    response, _ = call(*route[:3], task_orchestrator.ProjectNotFound("p1"))
    assert (response.status_code, response.json()) == (404, {"detail": "Project not found"})

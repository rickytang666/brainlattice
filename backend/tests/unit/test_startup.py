"""a server missing its model or its storage settings fails at startup, so it never takes traffic."""

import pytest
from fastapi.testclient import TestClient

import main
from main import STORAGE_SETTINGS, app
from services import embedding_service


@pytest.fixture(autouse=True)
def storage_settings(monkeypatch):
    for name in STORAGE_SETTINGS:
        monkeypatch.setattr(main.settings, name, "set")


@pytest.mark.parametrize("name", STORAGE_SETTINGS)
def test_a_missing_storage_setting_stops_startup_and_is_named(monkeypatch, name):
    monkeypatch.setattr(main.settings, name, None)
    with pytest.raises(RuntimeError, match=f"missing settings: {name}$"):
        with TestClient(app):
            pass


def test_removed_endpoints_are_gone_and_their_neighbor_is_not():
    routes = {(method, path) for path, methods in app.openapi()["paths"].items() for method in methods}
    removed = {
        ("post", "/api/project/save"),
        ("get", "/api/project/{project_id}"),
        ("post", "/api/ingest/upload"),
        ("post", "/api/ingest/retry/{job_id}"),
    }
    assert not removed & routes
    assert ("delete", "/api/project/{project_id}") in routes


def test_preload_flag_loads_the_model_at_startup(monkeypatch):
    loads = []
    monkeypatch.setenv("PRELOAD_EMBEDDING_MODEL", "1")
    monkeypatch.setattr(embedding_service, "load_model", lambda: loads.append(1))
    with TestClient(app):
        assert loads == [1]


def test_without_the_flag_startup_skips_the_model(monkeypatch):
    loads = []
    monkeypatch.delenv("PRELOAD_EMBEDDING_MODEL", raising=False)
    monkeypatch.setattr(embedding_service, "load_model", lambda: loads.append(1))
    with TestClient(app):
        assert loads == []

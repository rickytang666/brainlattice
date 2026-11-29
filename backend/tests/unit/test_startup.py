"""the deployed image loads the embedding model at startup, so a broken image never takes traffic."""
from fastapi.testclient import TestClient

from main import app
from services import embedding_service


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

"""the single-node note endpoint retrieves rag context for that concept before generating."""
import asyncio
from types import SimpleNamespace

from core.dependencies import UserContext
from core.llm_key import LLMKey
from db import models
from routers import project
from services.llm import note_service

PROJECT_ID = "11111111-1111-1111-1111-111111111111"


class FakeQuery:
    def __init__(self, model, db):
        self.model, self.db = model, db

    def filter(self, *_):
        return self

    def first(self):
        if self.model is models.Project:
            return SimpleNamespace(id=PROJECT_ID)
        return self.db.node

    def all(self):
        return [("stroma",), ("thylakoid",)]


class FakeDb:
    def __init__(self):
        self.node = SimpleNamespace(content=None, outbound_links=["thylakoid"])
        self.commits = 0

    def query(self, model):
        return FakeQuery(model, self)

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass


class FakeNoteService:
    calls = []

    def __init__(self, llm):
        FakeNoteService.calls.append(("init", llm))

    def prepare_contexts(self, project_id, concept_ids):
        FakeNoteService.calls.append(("prepare", project_id, concept_ids))
        return ["chloroplast chunk"]

    async def generate_note(self, concept_id, context_chunks, valid_concept_ids, outbound_links=None):
        FakeNoteService.calls.append(("generate", concept_id, context_chunks, valid_concept_ids, outbound_links))
        return "note"


def test_note_is_generated_from_the_concepts_rag_context(monkeypatch):
    FakeNoteService.calls = []
    monkeypatch.setattr(note_service, "NodeNoteService", FakeNoteService)
    db = FakeDb()
    llm = LLMKey("openai", "k")
    context = UserContext(user_id="u", is_anonymous=False, llm=llm)

    result = asyncio.run(project.get_node_note(PROJECT_ID, "stroma", regenerate=True, db=db, context=context))

    assert FakeNoteService.calls == [
        ("init", llm),
        ("prepare", PROJECT_ID, ["stroma"]),
        ("generate", "stroma", "chloroplast chunk", {"stroma", "thylakoid"}, ["thylakoid"]),
    ]
    assert result["content"] == "note"
    assert db.node.content == "note" and db.commits == 1

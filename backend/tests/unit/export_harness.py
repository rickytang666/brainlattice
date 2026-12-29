"""fakes for driving ExportProcessor without a database, model, or storage."""

import asyncio
import contextlib
import threading
import time
import uuid

import httpx
import openai
import pytest
from fake_db import FakeQuery

from core.llm_key import LLMKey
from db import models
from services import export_hold, export_processor, storage_service
from services.embedding_service import MODEL_NAME
from services.export_processor import ExportProcessor

PROJECT_ID = uuid.uuid4()
LLM = LLMKey("openrouter", "test-key")
REQUEST = httpx.Request("POST", "https://openrouter.ai/api/v1/chat/completions")


def client_error(code=400):
    return openai.BadRequestError("bad request", response=httpx.Response(code, request=REQUEST), body=None)


def timeout():
    return openai.APITimeoutError(request=REQUEST)


def empty_note():
    # a per-note failure: other notes can still succeed
    return ValueError("model returned an empty note")


class FakeDB:
    def __init__(self, project, nodes):
        self.project = project
        self.nodes = nodes
        self.commits = 0

    def query(self, model):
        if model is models.Project:
            return FakeQuery([self.project])
        if model is models.GraphNode.concept_id:
            return FakeQuery([(n.concept_id,) for n in self.nodes])
        return FakeQuery(self.nodes)

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass

    def close(self):
        pass


class FakeNotes:
    """fails each concept in `failures` with its error, or with a list of them one call at a time
    (None succeeds, and an exhausted list succeeds); counts calls per concept"""

    def __init__(self, failures, delay=0.0):
        self.failures = failures
        self.delay = delay
        self.calls = {}
        # (concept_id, perf_counter) for every call, in start order
        self.started = []
        self.prepared = []
        self.in_flight = 0
        self.max_in_flight = 0
        self.timings = {}

    def prepare_contexts(self, project_id, concept_ids):
        self.prepared.append(list(concept_ids))
        return ["context" for _ in concept_ids]

    async def generate_note(self, concept_id, context_chunks, valid_concept_ids, outbound_links=None):
        self.calls[concept_id] = self.calls.get(concept_id, 0) + 1
        self.started.append((concept_id, time.perf_counter()))
        self.in_flight += 1
        self.max_in_flight = max(self.max_in_flight, self.in_flight)
        try:
            if self.delay:
                await asyncio.sleep(self.delay)
            failure = self.failures.get(concept_id)
            if isinstance(failure, list):
                failure = failure.pop(0) if failure else None
            if failure is not None:
                raise failure()
            return f"# {concept_id}\nreal note"
        finally:
            self.in_flight -= 1


class FakeHold:
    """in-memory stand-in for the projects table's export hold columns, with a movable clock"""

    def __init__(self):
        self.token = None
        self.until = None
        self.now = time.monotonic()
        self._issued = 0
        self.renewals = 0

    def _lapsed(self):
        return self.until is None or self.until < self.now

    def _new_token(self):
        self._issued += 1
        return f"token-{self._issued}"

    def acquire(self, db, project_id, token=None, attempt=0):
        claimable = [] if token is None else [token, *(f"{token}.{earlier}" for earlier in range(attempt))]
        if not (self.token in claimable if token is not None else self._lapsed()):
            return None
        new_token = self._new_token() if token is None else f"{token}.{attempt}"
        self.token, self.until = new_token, self.now + export_hold.HOLD_SECONDS
        return self.token

    def hand_off(self, db, project_id, held, to=None):
        if held != self.token:
            return None
        self.token, self.until = to or self._new_token(), self.now + export_hold.HOLD_SECONDS
        return self.token

    def release(self, db, project_id, held):
        if held != self.token:
            return False
        self.token = self.until = None
        return True

    def renew(self, db, project_id, held):
        if held != self.token:
            return False
        self.until = self.now + export_hold.HOLD_SECONDS
        self.renewals += 1
        return True

    def install(self, monkeypatch):
        for name in ("acquire", "hand_off", "release", "renew"):
            monkeypatch.setattr(export_hold, name, getattr(self, name))
        monkeypatch.setattr(export_hold, "SessionLocal", contextlib.nullcontext)
        return self


def renewing_threads():
    """every running renewal thread, with the event that stops it"""
    running = {}
    for thread in threading.enumerate():
        # start_renewing runs _keep_renewing in a copied context, so it is an argument and not the thread's target
        args = getattr(thread, "_args", None)
        if args and args[0] is export_hold._keep_renewing:
            running[thread] = args[-1]
    return running


class FakeStorage:
    def __init__(self):
        self.uploads = {}

    def upload_file(self, content, key):
        self.uploads[key] = content


@pytest.fixture
def harness(monkeypatch):
    fake_hold = FakeHold().install(monkeypatch)

    def build(concepts, failures, content=None, stored_models=frozenset({MODEL_NAME}), delay=0.0):
        project = models.Project(id=PROJECT_ID, title="bio", project_metadata={"export": {"status": "pending"}})
        nodes = [
            models.GraphNode(project_id=PROJECT_ID, concept_id=c, content=(content or {}).get(c), aliases=[])
            for c in concepts
        ]
        db = FakeDB(project, nodes)
        storage = FakeStorage()
        monkeypatch.setattr(export_processor, "SessionLocal", lambda: db)
        monkeypatch.setattr(storage_service, "get_storage_service", lambda: storage)

        def pending(self, _db, exhausted):
            return FakeQuery([n for n in nodes if not ExportProcessor._has_note(n) and n.concept_id not in exhausted])

        monkeypatch.setattr(ExportProcessor, "_pending_query", pending)
        monkeypatch.setattr(ExportProcessor, "_stored_embedding_models", lambda self, _db: set(stored_models))

        processor = ExportProcessor(project_id=str(PROJECT_ID), user_id="u", llm=LLM)
        processor.note_service = FakeNotes(failures, delay=delay)
        enqueued = []

        async def enqueue(hold_token):
            enqueued.append(1)
            # the next process() call stands in for the next step, which carries the handed-off hold
            processor.hold_token = hold_token

        processor._enqueue_next_step = enqueue
        return processor, project, nodes, storage, enqueued

    # shared by every processor a test builds, like the one projects row they would share
    build.hold = fake_hold
    return build


def run_until_done(processor, max_steps=20):
    for _ in range(max_steps):
        result = asyncio.run(processor.process())
        if result["export_status"] != "batch_partial":
            return result
    raise AssertionError("export never finished")


def export_meta(project):
    return project.project_metadata["export"]

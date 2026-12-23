"""at most one export chain runs per project: a second trigger or a duplicate task delivery
generates no notes while another dispatch holds the project."""
import asyncio

import pytest
from fastapi import BackgroundTasks, HTTPException

from core.dependencies import UserContext
from db import models
from export_harness import LLM, PROJECT_ID, FakeDB, FakeHold, FakeNotes, export_meta, harness, timeout  # noqa: F401
from routers import export
from services import export_hold, export_processor, task_orchestrator
from services.export_processor import NOTE_CONCURRENCY, ExportProcessor

USER = "u"
CONCEPTS = [f"concept {i:03d}" for i in range(NOTE_CONCURRENCY * 2 + 5)]


def ctx():
    return UserContext(user_id=USER, is_anonymous=False, llm=LLM)


class FakeOrchestrator:
    def __init__(self, error=None):
        self.triggers = []
        self.error = error

    def __call__(self):
        return self

    async def trigger_export(self, **kwargs):
        if self.error:
            raise self.error
        self.triggers.append(kwargs)
        return "task_1"


@pytest.fixture
def route(monkeypatch):
    hold = FakeHold().install(monkeypatch)
    project = models.Project(id=PROJECT_ID, title="bio", user_id=USER, project_metadata={})
    orchestrator = FakeOrchestrator()
    monkeypatch.setattr(task_orchestrator, "TaskOrchestrator", orchestrator)

    def trigger(context=None):
        return asyncio.run(export.trigger_obsidian_export(
            str(PROJECT_ID), BackgroundTasks(), db=FakeDB(project, []), context=context or ctx()
        ))

    return trigger, project, hold, orchestrator


class TestTrigger:
    def test_first_trigger_hands_its_hold_to_the_export_task(self, route):
        trigger, project, hold, orchestrator = route

        res = trigger()

        assert res["already_running"] is False
        assert [t["hold_token"] for t in orchestrator.triggers] == [hold.token]
        assert export_meta(project)["status"] == "pending"

    def test_trigger_while_running_returns_its_status_without_a_second_chain(self, route):
        trigger, project, _, orchestrator = route
        trigger()
        running = {"status": "generating", "progress": 40, "message": "generating notes: 40/100"}
        project.project_metadata = {"export": dict(running)}

        res = trigger()

        assert res["already_running"] is True
        assert res["export"] == running
        assert len(orchestrator.triggers) == 1
        assert export_meta(project) == running

    def test_trigger_after_the_chain_released_its_hold_starts_a_new_export(self, route):
        trigger, _, hold, orchestrator = route
        trigger()
        hold.release(None, str(PROJECT_ID), hold.token)

        assert trigger()["already_running"] is False
        assert len(orchestrator.triggers) == 2

    def test_crashed_chain_blocks_trigger_only_until_the_hold_lapses(self, route):
        trigger, _, hold, orchestrator = route
        trigger()

        hold.now += export_hold.HOLD_SECONDS - 1
        assert trigger()["already_running"] is True
        hold.now += 2
        assert trigger()["already_running"] is False
        assert len(orchestrator.triggers) == 2

    def test_trigger_without_a_key_is_400_and_leaves_the_project_untouched(self, route):
        trigger, project, hold, orchestrator = route

        with pytest.raises(HTTPException) as exc:
            trigger(UserContext(user_id=USER, is_anonymous=False))

        assert exc.value.status_code == 400
        assert "api key is required" in exc.value.detail
        assert hold.token is None
        assert project.project_metadata == {}
        assert orchestrator.triggers == []

    def test_failed_dispatch_releases_the_hold(self, route, monkeypatch):
        trigger, _, hold, _ = route
        monkeypatch.setattr(task_orchestrator, "TaskOrchestrator", FakeOrchestrator(error=RuntimeError("queue down")))

        with pytest.raises(Exception):
            trigger()

        assert hold.token is None


def delivery(hold_token, delay=0.0, attempt=0):
    """another delivery of an export task for the harness project, sharing its database and hold"""
    processor = ExportProcessor(
        project_id=str(PROJECT_ID), user_id=USER, llm=LLM, hold_token=hold_token, attempt=attempt
    )
    processor.note_service = FakeNotes({}, delay=delay)
    processor.enqueued = []

    async def enqueue(token):
        processor.enqueued.append(token)

    processor._enqueue_next_step = enqueue
    return processor


class TestDuplicateDelivery:
    def test_duplicate_while_the_first_runs_exits_without_generating(self, harness):
        _, project, nodes, _, _ = harness(CONCEPTS[:3], {})
        token = harness.hold.acquire(None, str(PROJECT_ID))
        first, duplicate = delivery(token, delay=0.05), delivery(token)

        async def both():
            return await asyncio.gather(first.process(), duplicate.process())

        first_result, duplicate_result = asyncio.run(both())

        assert first_result["export_status"] == "assembly_completed"
        assert duplicate_result["export_status"] == "skipped"
        assert duplicate.note_service.calls == {}
        assert set(first.note_service.calls.values()) == {1}
        assert export_meta(project)["status"] == "complete"

    def test_redelivered_earlier_step_exits_after_the_hand_off(self, harness, monkeypatch):
        monkeypatch.setattr(export_processor, "NOTE_TIME_BUDGET_SECONDS", 0)
        harness(CONCEPTS, {})
        token = harness.hold.acquire(None, str(PROJECT_ID))
        step = delivery(token)
        assert asyncio.run(step.process())["export_status"] == "batch_partial"

        redelivered = delivery(token)
        assert asyncio.run(redelivered.process())["export_status"] == "skipped"
        assert redelivered.note_service.calls == {}
        assert redelivered.enqueued == []

        next_step = delivery(step.enqueued[0])
        assert asyncio.run(next_step.process())["export_status"] == "batch_partial"
        assert next_step.note_service.calls.keys().isdisjoint(step.note_service.calls)

    def test_queue_retry_of_a_crashed_dispatch_takes_over_its_hold(self, harness):
        _, _, nodes, _, _ = harness(CONCEPTS[:3], {})
        token = harness.hold.acquire(None, str(PROJECT_ID))
        # a dispatch claims the hold, then its instance dies without releasing it
        harness.hold.acquire(None, str(PROJECT_ID), token)

        assert asyncio.run(delivery(token).process())["export_status"] == "skipped"
        retry = delivery(token, attempt=1)
        assert asyncio.run(retry.process())["export_status"] == "assembly_completed"
        assert all(n.content for n in nodes)
        assert harness.hold.token is None

    def test_queue_retry_of_an_earlier_step_exits_after_the_hand_off(self, harness, monkeypatch):
        monkeypatch.setattr(export_processor, "NOTE_TIME_BUDGET_SECONDS", 0)
        harness(CONCEPTS, {})
        token = harness.hold.acquire(None, str(PROJECT_ID))
        step = delivery(token)
        assert asyncio.run(step.process())["export_status"] == "batch_partial"

        # the step handed off and re-enqueued, but its 200 never reached the queue
        retry = delivery(token, attempt=1)
        assert asyncio.run(retry.process())["export_status"] == "skipped"
        assert retry.note_service.calls == {}

    @pytest.mark.parametrize("attempt", [0, 1])
    def test_late_delivery_after_a_failed_chain_released_does_not_restart_it(self, harness, attempt):
        _, project, *_ = harness(CONCEPTS[:3], {})
        token = harness.hold.acquire(None, str(PROJECT_ID))
        failing = delivery(token)
        failing._check_embedding_model = lambda db: (_ for _ in ()).throw(ValueError("bad graph"))
        assert asyncio.run(failing.process())["export_status"] == "failed"
        assert harness.hold.token is None

        late = delivery(token, attempt=attempt)
        assert asyncio.run(late.process())["export_status"] == "skipped"
        assert late.note_service.calls == {}
        assert export_meta(project)["status"] == "failed"


class TestHoldLifecycle:
    def test_finished_chain_releases_the_hold(self, harness):
        processor, *_ = harness(CONCEPTS[:3], {})
        assert asyncio.run(processor.process())["export_status"] == "assembly_completed"
        assert harness.hold.token is None

    def test_failed_dispatch_releases_the_hold(self, harness):
        processor, *_ = harness(["grana"], {})
        processor._check_embedding_model = lambda db: (_ for _ in ()).throw(ValueError("bad graph"))
        assert asyncio.run(processor.process())["export_status"] == "failed"
        assert harness.hold.token is None

    def test_transient_failure_hands_the_hold_back_to_the_queue_retry(self, harness):
        harness(["grana", "stroma"], {})
        token = harness.hold.acquire(None, str(PROJECT_ID))
        failing = delivery(token)
        failing.retry_pending = True

        async def enqueue(hold_token):
            raise timeout()

        failing._enqueue_next_step = enqueue
        failing._may_start_note = lambda deadline: False
        with pytest.raises(Exception):
            asyncio.run(failing.process())

        assert harness.hold.token == token
        retried = delivery(token)
        assert asyncio.run(retried.process())["export_status"] == "assembly_completed"

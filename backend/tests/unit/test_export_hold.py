"""at most one export chain runs per project: a second trigger or a duplicate task delivery
generates no notes while another dispatch holds the project."""

import asyncio
import os
import time
import uuid

import openai
import pytest
from export_harness import (  # noqa: F401 (harness is a fixture)
    LLM,
    PROJECT_ID,
    FakeDB,
    FakeHold,
    FakeNotes,
    export_meta,
    harness,
    renewing_threads,
    timeout,
)
from fastapi import BackgroundTasks, HTTPException
from google.api_core.exceptions import DeadlineExceeded
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from core.dependencies import UserContext
from db import models
from routers import export
from services import export_hold, export_processor, task_orchestrator
from services.export_processor import NOTE_CONCURRENCY, ExportProcessor
from services.queue_service import QueueError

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
        return asyncio.run(
            export.trigger_obsidian_export(
                str(PROJECT_ID), BackgroundTasks(), db=FakeDB(project, []), context=context or ctx()
            )
        )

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
        assert "API key is required" in exc.value.detail
        assert hold.token is None
        assert project.project_metadata == {}
        assert orchestrator.triggers == []

    def test_failed_dispatch_releases_the_hold(self, route, monkeypatch):
        trigger, _, hold, _ = route
        monkeypatch.setattr(task_orchestrator, "TaskOrchestrator", FakeOrchestrator(error=RuntimeError("queue down")))

        with pytest.raises(HTTPException):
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
        _, project, _nodes, _, _ = harness(CONCEPTS[:3], {})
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
        with pytest.raises(openai.APITimeoutError):
            asyncio.run(failing.process())

        assert harness.hold.token == token
        retried = delivery(token)
        assert asyncio.run(retried.process())["export_status"] == "assembly_completed"

    @pytest.mark.parametrize("accepted_task_runs", ["before the timeout", "after the timeout"])
    def test_a_publish_that_timed_out_but_was_accepted_runs_one_chain(self, harness, accepted_task_runs):
        _, project, *_ = harness(["grana", "stroma"], {})
        token = harness.hold.acquire(None, str(PROJECT_ID))
        failing = delivery(token)
        failing.retry_pending = True
        failing._may_start_note = lambda deadline: False
        accepted = []

        async def enqueue(hold_token):
            accepted.append(delivery(hold_token))
            if accepted_task_runs == "before the timeout":
                await accepted[0].process()
            raise QueueError("too slow") from DeadlineExceeded("too slow")

        failing._enqueue_next_step = enqueue
        with pytest.raises(QueueError):
            asyncio.run(failing.process())
        if accepted_task_runs == "after the timeout":
            assert asyncio.run(accepted[0].process())["export_status"] == "skipped"

        retried = delivery(token, attempt=1)
        asyncio.run(retried.process())
        assert (retried.note_service.calls == {}) != (accepted[0].note_service.calls == {})
        assert export_meta(project)["status"] == "complete"
        assert harness.hold.token is None


def wait_until(condition, seconds=2.0):
    give_up_at = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < give_up_at, "condition never became true"
        time.sleep(0.002)


def test_a_live_dispatch_can_miss_renewals_without_losing_its_hold():
    assert export_hold.RENEW_SECONDS * 3 < export_hold.HOLD_SECONDS


class TestRenewal:
    @pytest.fixture(autouse=True)
    def fast_renewal(self, monkeypatch):
        monkeypatch.setattr(export_hold, "RENEW_SECONDS", 0.005)

    def test_running_dispatch_outlives_the_hold_length(self, harness):
        harness(CONCEPTS[:1], {})
        hold = harness.hold
        token = hold.acquire(None, str(PROJECT_ID))
        running = delivery(token)
        started = time.monotonic()

        async def slow_note(*args, **kwargs):
            for _ in range(3):
                hold.now += export_hold.HOLD_SECONDS - 1
                seen = hold.renewals
                while hold.renewals <= seen + 1:
                    assert time.monotonic() < started + 2, "the hold was never renewed"
                    await asyncio.sleep(0.002)
                assert hold.acquire(None, str(PROJECT_ID)) is None
            return "# note"

        running.note_service.generate_note = slow_note
        assert asyncio.run(running.process())["export_status"] == "assembly_completed"
        assert hold.token is None

    def test_renews_while_vault_assembly_blocks_the_event_loop(self, harness):
        harness(CONCEPTS[:1], {})
        running = delivery(harness.hold.acquire(None, str(PROJECT_ID)))

        async def blocking_assembly(db, note_failures):
            seen = harness.hold.renewals
            wait_until(lambda: harness.hold.renewals > seen + 1)
            return {}

        running._assemble_vault = blocking_assembly
        assert asyncio.run(running.process())["export_status"] == "assembly_completed"

    def test_killed_dispatch_frees_the_project_within_two_minutes(self, route):
        trigger, _, hold, orchestrator = route
        trigger()
        claimed = hold.acquire(None, str(PROJECT_ID), hold.token)
        renewing = export_hold.start_renewing(str(PROJECT_ID), claimed)
        wait_until(lambda: hold.renewals > 0)
        assert len(renewing_threads()) == 1
        # a killed process takes its renewing thread with it
        renewing.set()
        wait_until(lambda: not renewing_threads())

        hold.now += 119
        assert trigger()["already_running"] is True
        hold.now += 2
        assert trigger()["already_running"] is False
        assert len(orchestrator.triggers) == 2

    def test_renewal_stops_once_a_retry_took_the_hold_over(self, harness):
        hold = harness.hold
        token = hold.acquire(None, str(PROJECT_ID))
        claimed = hold.acquire(None, str(PROJECT_ID), token)
        export_hold.start_renewing(str(PROJECT_ID), claimed)
        wait_until(lambda: hold.renewals > 0)

        taken = hold.acquire(None, str(PROJECT_ID), token, attempt=1)
        until = hold.until
        wait_until(lambda: not renewing_threads())
        assert (hold.token, hold.until) == (taken, until)

    def test_failed_renewal_is_tried_again(self, harness, monkeypatch):
        hold = harness.hold
        claimed = hold.acquire(None, str(PROJECT_ID))
        failures = [RuntimeError("database unreachable")] * 2

        def flaky(*args):
            if failures:
                raise failures.pop()
            return hold.renew(*args)

        monkeypatch.setattr(export_hold, "renew", flaky)
        renewing = export_hold.start_renewing(str(PROJECT_ID), claimed)
        wait_until(lambda: hold.renewals > 0)
        renewing.set()

    def test_hung_dispatch_stops_renewing_at_the_queue_deadline(self, harness, monkeypatch):
        monkeypatch.setattr(export_hold, "DISPATCH_DEADLINE_SECONDS", 0.5)
        export_hold.start_renewing(str(PROJECT_ID), harness.hold.acquire(None, str(PROJECT_ID)))
        wait_until(lambda: harness.hold.renewals > 0)
        wait_until(lambda: not renewing_threads())

    def test_dispatch_stops_renewing_when_it_ends(self, harness):
        harness(CONCEPTS[:1], {})
        asyncio.run(delivery(harness.hold.acquire(None, str(PROJECT_ID))).process())
        wait_until(lambda: not renewing_threads())


# runs against a real postgres only when one is provided (ci sets it)
TEST_DB = os.environ.get("MIGRATE_TEST_DATABASE_URL")


@pytest.mark.skipif(not TEST_DB, reason="MIGRATE_TEST_DATABASE_URL not set")
class TestAgainstPostgres:
    @pytest.fixture
    def db(self):
        schema = f"hold_test_{uuid.uuid4().hex[:8]}"
        engine = create_engine(TEST_DB, connect_args={"options": f"-csearch_path={schema}"})
        with engine.begin() as conn:
            conn.execute(text(f"create schema {schema}"))
        models.Project.__table__.create(engine)
        with Session(engine) as session:
            session.add(models.Project(id=PROJECT_ID, title="bio"))
            session.commit()
            yield session
        with engine.begin() as conn:
            conn.execute(text(f"drop schema {schema} cascade"))
        engine.dispose()

    @staticmethod
    def hold_row(db):
        return db.query(models.Project.export_hold_token, models.Project.export_hold_until).one()

    def test_renewal_extends_only_a_hold_still_owned(self, db):
        token = export_hold.acquire(db, PROJECT_ID)
        claimed = export_hold.acquire(db, PROJECT_ID, token)
        before = self.hold_row(db)
        db.rollback()

        assert export_hold.renew(db, PROJECT_ID, claimed) is True
        assert self.hold_row(db).export_hold_until > before.export_hold_until

        taken = export_hold.acquire(db, PROJECT_ID, token, attempt=1)
        after_takeover = self.hold_row(db)
        assert after_takeover.export_hold_token == taken
        assert export_hold.renew(db, PROJECT_ID, claimed) is False
        assert self.hold_row(db) == after_takeover

    def test_a_released_hold_is_not_renewed_back(self, db):
        token = export_hold.acquire(db, PROJECT_ID)
        export_hold.release(db, PROJECT_ID, token)

        assert export_hold.renew(db, PROJECT_ID, token) is False
        assert tuple(self.hold_row(db)) == (None, None)

"""an export on a key whose per-minute limit is far below its concurrency finishes with no attempt spent on a 429."""

import asyncio
import types

import pytest
from export_harness import export_meta, harness  # noqa: F401 (harness is a fixture)
from test_rate_limits import gemini_429, openrouter_429

from services import export_processor
from services.export_processor import NOTE_CONCURRENCY
from services.llm.adaptive_slots import AdaptiveSlots

WINDOW_SECONDS = 60.0


class SimulatedLoop(asyncio.SelectorEventLoop):
    """jumps to the next timer instead of sleeping, so minutes of pauses run instantly"""

    def __init__(self):
        self.now = 0.0
        super().__init__()
        real_select = self._selector.select

        def select(timeout=None):
            if timeout:
                self.now += timeout
            return real_select(0 if timeout is not None else None)

        self._selector.select = select

    def time(self):
        return self.now


class LimitedProvider:
    """stands in for the note service: allows `per_minute` requests in each minute, then answers 429"""

    def __init__(self, clock, per_minute, reports_retry_after, seconds_per_note):
        self.clock = clock
        self.per_minute = per_minute
        self.reports_retry_after = reports_retry_after
        self.seconds_per_note = seconds_per_note
        self.timings = {}
        self.window = None
        self.used = 0

    def prepare_contexts(self, project_id, concept_ids):
        return ["context" for _ in concept_ids]

    async def generate_note(self, concept_id, context_chunks, valid_concept_ids, outbound_links=None):
        window, elapsed = divmod(self.clock(), WINDOW_SECONDS)
        if window != self.window:
            self.window, self.used = window, 0
        if self.used >= self.per_minute:
            await asyncio.sleep(0.2)
            if self.reports_retry_after:
                raise gemini_429(retry_delay=f"{WINDOW_SECONDS - elapsed:.3f}s")
            raise openrouter_429("Rate limit exceeded: free-models-per-min.")
        self.used += 1
        await asyncio.sleep(self.seconds_per_note)
        return f"# {concept_id}\nreal note"


@pytest.fixture
def simulated(monkeypatch):
    loops = []

    def clock():
        return loops[-1].now

    async def run_inline(func, *args):
        # a real thread would let the clock jump to a timeout while it works
        return func(*args)

    def run(processor, max_steps=30):
        with asyncio.Runner(loop_factory=lambda: loops.append(SimulatedLoop()) or loops[-1]) as runner:
            for _ in range(max_steps):
                result = runner.run(processor.process())
                if result["export_status"] != "batch_partial":
                    return result
        raise AssertionError("export never finished")

    monkeypatch.setattr(export_processor, "time", types.SimpleNamespace(perf_counter=clock))
    monkeypatch.setattr(asyncio, "to_thread", run_inline)
    return clock, run


@pytest.mark.parametrize("notes", [14, 230])
@pytest.mark.parametrize("reports_retry_after", [True, False], ids=["retry-after", "no-retry-after"])
@pytest.mark.parametrize("per_minute", [2, 5, 10])
def test_slow_key_never_spends_an_attempt_on_a_429(harness, simulated, per_minute, reports_retry_after, notes):
    clock, run = simulated
    processor, project, *_ = harness([f"concept {i:03d}" for i in range(notes)], {})
    processor.note_service = LimitedProvider(clock, per_minute, reports_retry_after, seconds_per_note=3.0)
    spent = []
    record_note = processor._record_note

    def record(node, concept_id, note_content, error, note_failures):
        if error is not None:
            spent.append(concept_id)
        return record_note(node, concept_id, note_content, error, note_failures)

    processor._record_note = record
    result = run(processor)

    assert result["export_status"] == "assembly_completed"
    assert spent == []
    assert export_meta(project)["failed_notes"] == 0


def test_slow_key_with_few_notes_still_stops_at_the_time_budget(harness, simulated):
    clock, run = simulated
    processor, _, _, _, enqueued = harness([f"concept {i:03d}" for i in range(NOTE_CONCURRENCY - 1)], {})
    processor.note_service = LimitedProvider(clock, 1, True, seconds_per_note=3.0)
    dispatch_ends = []
    enqueue = processor._enqueue_next_step

    async def record_end(hold_token):
        dispatch_ends.append(clock())
        await enqueue(hold_token)

    processor._enqueue_next_step = record_end
    with pytest.raises(AssertionError, match="never finished"):
        run(processor, max_steps=1)

    assert enqueued
    # one last pause and note may still run past the budget
    assert dispatch_ends[0] <= export_processor.NOTE_TIME_BUDGET_SECONDS + WINDOW_SECONDS + 3.0


def test_concurrency_recovers_after_one_rate_limit(harness):
    concepts = [f"concept {i:03d}" for i in range(500)]
    processor, project, *_ = harness(concepts, {"concept 000": [lambda: gemini_429(retry_delay="0s")]}, delay=0.001)

    assert asyncio.run(processor.process())["export_status"] == "assembly_completed"
    assert processor._slots.cuts == 1
    assert processor._slots.size > NOTE_CONCURRENCY // 2
    assert export_meta(project)["failed_notes"] == 0


class TestAdaptiveSlots:
    def test_a_burst_of_rejections_is_one_cut(self):
        async def scenario():
            slots = AdaptiveSlots(8)

            async def rejected():
                async with slots.slot():
                    cuts = slots.cuts
                    await asyncio.sleep(0)
                    slots.cut_since(cuts)

            await asyncio.gather(*(rejected() for _ in range(8)))
            return slots.size

        assert asyncio.run(scenario()) == 4

    def test_never_drops_below_one_or_grows_past_the_maximum(self):
        async def scenario():
            slots = AdaptiveSlots(2)
            async with slots.slot():
                for _ in range(3):
                    slots.cut_since(slots.cuts)
                lowest = slots.size
                for _ in range(10):
                    slots.record_success()
            return lowest, slots.size

        assert asyncio.run(scenario()) == (1, 2)

    def test_most_rejected_waiter_goes_first(self):
        async def scenario():
            slots, order = AdaptiveSlots(1), []

            async def wait(name, rejections):
                async with slots.slot(rejections):
                    order.append(name)

            async with slots.slot():
                waiters = [asyncio.create_task(wait(*w)) for w in [("new", 0), ("newer", 0), ("rejected", 2)]]
                await asyncio.sleep(0)
            await asyncio.gather(*waiters)
            return order

        assert asyncio.run(scenario()) == ["rejected", "new", "newer"]

    @pytest.mark.parametrize("has_turn", [True, False])
    def test_a_cancelled_waiter_gives_its_slot_back(self, has_turn):
        async def scenario():
            slots = AdaptiveSlots(1)

            async def wait():
                async with slots.slot():
                    pass

            async with slots.slot():
                waiter = asyncio.create_task(wait())
                await asyncio.sleep(0)
                if not has_turn:
                    waiter.cancel()
            waiter.cancel()
            await asyncio.gather(waiter, return_exceptions=True)
            assert waiter.cancelled()
            await asyncio.wait_for(wait(), 1)

        asyncio.run(scenario())

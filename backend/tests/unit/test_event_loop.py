"""jobs share the event loop with web requests, so their slow steps must run off it."""

import asyncio
import time

import pytest
from test_ingest_retry_chunks import (
    FakeBuilder,
    FakeConnector,
    FakeEmbedder,
    FakePDF,
    FakeStorage,
    pipeline,  # noqa: F401  a fixture
)

from core.llm_key import LLMKey
from services import ingestion_processor, task_runner

SLOW_SECONDS = 0.3


@pytest.fixture(scope="module", autouse=True)
def ai_library_loaded():
    # compiling its huge price list stalls the loop from any thread; the server image ships that file compiled
    ingestion_processor.text_agent(LLMKey("anthropic", "test-key"))


async def longest_stall(work):
    """seconds the event loop was unable to run anything else while this work ran"""
    stall = 0.0

    async def tick():
        nonlocal stall
        while True:
            start = time.perf_counter()
            await asyncio.sleep(0.01)
            stall = max(stall, time.perf_counter() - start)

    ticking = asyncio.create_task(tick())
    await asyncio.sleep(0)
    await work
    # lets a tick that was due during a stall finish and be counted
    await asyncio.sleep(0.02)
    ticking.cancel()
    return stall


def slowed(method):
    def slow(*args, **kwargs):
        time.sleep(SLOW_SECONDS)
        return method(*args, **kwargs)

    return slow


@pytest.mark.parametrize(
    ("owner", "step"),
    [
        (FakeStorage, "download_file"),
        (FakePDF, "extract_content"),
        (FakeEmbedder, "get_embeddings"),
        (FakeBuilder, "build"),
        (FakeConnector, "connect_orphans"),
        (ingestion_processor, "text_agent"),
    ],
    ids=lambda value: value if isinstance(value, str) else "",
)
def test_a_slow_ingest_step_does_not_block_requests(pipeline, monkeypatch, owner, step):
    _, jobs, run = pipeline
    monkeypatch.setattr(owner, step, slowed(getattr(owner, step)))
    real_run, stalls = asyncio.run, []

    async def measured(work):
        stalls.append(await longest_stall(work))

    monkeypatch.setattr(asyncio, "run", lambda work: real_run(measured(work)))
    run()

    assert jobs.status == "completed"
    assert stalls[0] < SLOW_SECONDS / 2


def test_two_ingests_never_run_heavy_steps_at_once():
    running, most = 0, 0

    def step():
        nonlocal running, most
        running += 1
        most = max(most, running)
        time.sleep(0.02)
        running -= 1

    async def main():
        await asyncio.gather(*(ingestion_processor._run_heavy(step) for _ in range(5)))

    asyncio.run(main())
    assert most == 1


@pytest.mark.parametrize("action", ["ingest", "prepare_export"])
def test_building_a_job_does_not_block_requests(monkeypatch, action):
    from services import export_processor

    class SlowToLoad:
        def __init__(self, **kwargs):
            time.sleep(SLOW_SECONDS)

        async def process(self):
            return {}

    monkeypatch.setattr(ingestion_processor, "IngestionProcessor", SlowToLoad)
    monkeypatch.setattr(export_processor, "ExportProcessor", SlowToLoad)

    stall = asyncio.run(longest_stall(task_runner.run_task({"action": action})))

    assert stall < SLOW_SECONDS / 2

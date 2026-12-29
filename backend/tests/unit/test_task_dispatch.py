"""every worker task goes through one dispatch: the queue when configured, otherwise the same
runner the /worker route uses, in-process."""

import asyncio

import pytest
from export_harness import PROJECT_ID, FakeDB, harness  # noqa: F401 (harness is a fixture)
from fastapi import BackgroundTasks
from test_project_deletion import FakeStorage

import db.session
from core.errors import UserFacingError
from core.llm_key import LLMKey
from db import models
from routers import worker
from services import export_processor, ingestion_processor, task_orchestrator, task_runner
from services.export_processor import ExportProcessor
from services.task_orchestrator import TaskOrchestrator

LLM = LLMKey("anthropic", "k")


class FakeQueue:
    def __init__(self):
        self.payloads = []

    def publish_task(self, destination_url, payload):
        self.payloads.append(payload)
        return "task_1"


class FakeJobs:
    def __init__(self):
        self.jobs = {}

    def get_job(self, job_id):
        return self.jobs.get(job_id)

    def create_job(self, job_id, job_type, metadata=None):
        self.jobs[job_id] = {"id": job_id, "status": "pending", "metadata": dict(metadata or {})}

    def update_progress(self, job_id, status, progress=None, details=None):
        self.jobs[job_id].update(status=status, result=details)


class Recorder:
    """stands in for a processor class, recording what each instance was built with"""

    def __init__(self, error=None):
        self.runs = []
        self.error = error

    def __call__(self, **kwargs):
        recorder = self

        class Processor:
            async def process(self):
                recorder.runs.append(kwargs)
                if recorder.error:
                    raise recorder.error
                return {}

        return Processor()


@pytest.fixture
def jobs():
    return FakeJobs()


@pytest.fixture
def configure(monkeypatch, jobs):
    def apply(queue):
        monkeypatch.setattr(task_orchestrator, "get_storage_service", FakeStorage)
        monkeypatch.setattr(task_orchestrator, "get_job_service", lambda: jobs)
        monkeypatch.setattr(task_runner, "get_job_service", lambda: jobs)
        monkeypatch.setattr(task_orchestrator, "get_queue_service", lambda: queue)
        # the local .env sets a worker url without a queue; that must still run in-process
        monkeypatch.setattr(task_orchestrator.settings, "WORKER_PUBLIC_URL", "https://worker.invalid")
        return TaskOrchestrator()

    return apply


@pytest.fixture
def exports(monkeypatch):
    recorder = Recorder()
    monkeypatch.setattr(export_processor, "ExportProcessor", recorder)
    return recorder


def trigger_export(orchestrator, background_tasks=None):
    return orchestrator.trigger_export(project_id="p1", user_id="u", background_tasks=background_tasks, llm=LLM)


@pytest.fixture
def owned_project(monkeypatch):
    """the project an ingest is finalized for, found without a database"""
    project = models.Project(
        id=PROJECT_ID, user_id="u", status="processing", project_metadata={"s3_key": "uploads/a.pdf"}
    )
    monkeypatch.setattr(db.session, "SessionLocal", lambda: FakeDB(project, []))
    return project


def finalize(orchestrator, background_tasks=None):
    return orchestrator.finalize_ingestion(str(PROJECT_ID), "uploads/a.pdf", "a.pdf", LLM, "u", background_tasks)


async def drain_local_tasks():
    while task_orchestrator._local_tasks:
        await asyncio.gather(*task_orchestrator._local_tasks)


class TestQueue:
    def test_configured_queue_gets_the_payload(self, configure, exports):
        queue = FakeQueue()
        background = BackgroundTasks()

        msg_id = asyncio.run(trigger_export(configure(queue), background))

        assert msg_id == "task_1"
        assert queue.payloads == [
            {
                "action": "prepare_export",
                "project_id": "p1",
                "user_id": "u",
                "export_token": None,
                "llm_provider": "anthropic",
                "llm_api_key": "k",
            }
        ]
        assert background.tasks == []
        assert exports.runs == []


class TestLocalFallback:
    def test_request_runs_the_task_after_responding(self, configure, exports):
        background = BackgroundTasks()

        msg_id = asyncio.run(trigger_export(configure(None), background))
        assert msg_id == "local_only"
        assert exports.runs == []

        asyncio.run(background())
        assert exports.runs == [
            {"project_id": "p1", "user_id": "u", "retry_pending": False, "hold_token": None, "attempt": 0, "llm": LLM}
        ]

    def test_without_a_request_the_task_runs_on_the_loop(self, configure, exports):
        async def main():
            msg_id = await trigger_export(configure(None))
            await drain_local_tasks()
            return msg_id

        assert asyncio.run(main()) == "local_only"
        assert len(exports.runs) == 1

    def test_failure_recorded_like_the_worker_records_it(self, configure, monkeypatch):
        monkeypatch.setattr(
            export_processor, "ExportProcessor", Recorder(error=ValueError("no notes could be generated"))
        )
        recorded = []
        monkeypatch.setattr(export_processor, "mark_export_failed", lambda *a: recorded.append(a))
        background = BackgroundTasks()

        asyncio.run(trigger_export(configure(None), background))
        asyncio.run(background())

        assert recorded == [("p1", "no notes could be generated")]

    def test_ingest_failure_marks_the_job_failed(self, configure, jobs, owned_project, monkeypatch):
        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", Recorder(error=ValueError("bad pdf")))
        background = BackgroundTasks()

        job_id = asyncio.run(finalize(configure(None), background))["job_id"]
        asyncio.run(background())

        assert jobs.jobs[job_id]["status"] == "failed"
        assert jobs.jobs[job_id]["result"] == {"error": "bad pdf"}


class TestUploadOwnership:
    @pytest.mark.parametrize("metadata", [{}, {"s3_key": "uploads/other.pdf"}])
    @pytest.mark.parametrize("first_check_passed", [False, True])
    def test_a_file_from_elsewhere_is_refused(
        self, configure, jobs, owned_project, monkeypatch, metadata, first_check_passed
    ):
        owned_project.project_metadata = metadata
        orchestrator = configure(None)
        if first_check_passed:

            async def passes(*args):
                pass

            monkeypatch.setattr(orchestrator, "_check_uploaded_file", passes)

        with pytest.raises(UserFacingError, match="wasn't uploaded for this project"):
            asyncio.run(finalize(orchestrator))
        assert jobs.jobs == {}


class TestSelfEnqueue:
    def test_export_step_continues_in_process_without_a_queue(self, configure, harness, monkeypatch):
        processor, *_ = harness(["grana"], {})
        configure(None)
        recorder = Recorder()
        # a fresh processor for the next step, not the harness one under test
        monkeypatch.setattr(export_processor, "ExportProcessor", recorder)

        async def main():
            await ExportProcessor._enqueue_next_step(processor, "next-token")
            await drain_local_tasks()

        asyncio.run(main())
        assert recorder.runs == [
            {
                "project_id": processor.project_id,
                "user_id": "u",
                "llm": processor.llm,
                "retry_pending": False,
                "hold_token": "next-token",
                "attempt": 0,
            }
        ]


class TestQueuedTaskKeys:
    @pytest.mark.parametrize("action", ["ingest", "prepare_export"])
    def test_worker_route_reads_the_provider_and_key(self, exports, monkeypatch, action):
        ingests = Recorder()
        monkeypatch.setattr(ingestion_processor, "IngestionProcessor", ingests)
        task = worker.WorkerTask(
            action=action, job_id="j", file_key="f", project_id="p", llm_provider="openai", llm_api_key="k"
        )

        result = asyncio.run(worker.run_task(task, authorized=True, retry_count=None))

        assert result["status"] == "completed"
        assert [run["llm"] for run in ingests.runs + exports.runs] == [LLMKey("openai", "k")]


class TestEntryPoints:
    @pytest.fixture
    def dispatched(self, monkeypatch):
        payloads = []
        monkeypatch.setattr(
            TaskOrchestrator, "_dispatch", lambda self, payload, bg=None: payloads.append(payload) or "m"
        )
        return payloads

    def test_ingest_dispatched_once_with_its_file_and_key(self, configure, owned_project, dispatched):
        job_id = asyncio.run(finalize(configure(FakeQueue())))["job_id"]
        assert dispatched == [
            {
                "action": "ingest",
                "job_id": job_id,
                "project_id": str(PROJECT_ID),
                "file_key": "uploads/a.pdf",
                "llm_provider": "anthropic",
                "llm_api_key": "k",
            }
        ]

    def test_export_dispatched_once(self, configure, dispatched):
        asyncio.run(trigger_export(configure(FakeQueue())))
        assert [p["action"] for p in dispatched] == ["prepare_export"]

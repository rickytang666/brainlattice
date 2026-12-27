import os
import uuid
import asyncio
import logging
from typing import Dict, Any, Optional, Set

from services.storage_service import get_storage_service
from services.job_service import get_job_service
from services.queue_service import get_queue_service
from core.auth import BYOK_FIELDS
from core.config import get_settings
from core.errors import QUEUE_FAILED_MESSAGE, UserFacingError
from core.llm_key import LLMKey

settings = get_settings()
logger = logging.getLogger(__name__)

class ProjectNotFound(Exception):
    """the project doesn't exist or belongs to another user"""


# strong refs: the event loop holds only weak refs to tasks, so an unreferenced one can be collected mid-run
_local_tasks: Set[asyncio.Task] = set()


def _ingest_payload(job_id, project_id, file_key, user_id, llm: LLMKey) -> Dict[str, Any]:
    return {
        "job_id": job_id,
        # only for the worker's logs; the job's metadata decides which project is ingested
        "project_id": project_id,
        "file_key": file_key,
        "action": "ingest",
        "user_id": user_id,
        **llm.payload_fields(),
    }


async def _run_local(payload: Dict[str, Any]):
    """the in-process stand-in for the /worker route; nothing retries, so every failure is final"""
    from core.errors import describe_error
    from core.logger import log_job_failed
    from services.task_runner import record_failure, run_task

    try:
        await run_task(payload)
    except Exception as e:
        log_job_failed(e)
        record_failure(payload, describe_error(e))


class TaskOrchestrator:
    """
    handles high-level api ingestion and task dispatching:
    upload to r2 -> create job -> publish task to the queue
    """

    def __init__(self):
        self.storage = get_storage_service()
        self.jobs = get_job_service()
        self.queue = get_queue_service()

    def _dispatch(self, payload: Dict[str, Any], background_tasks: Optional[Any] = None) -> str:
        """publishes a worker task to the queue, or runs it in-process when no queue is configured"""
        worker_url = settings.WORKER_PUBLIC_URL
        task_name = f"{payload['action']} for project {payload['project_id']}"
        if payload.get("job_id"):
            task_name += f", job {payload['job_id']}"
        if worker_url and self.queue:
            message_id = self.queue.publish_task(destination_url=worker_url, payload=payload)
            logger.info(f"queued {task_name}")
            return message_id

        logger.warning(f"no task queue configured, running {task_name} in-process")
        if background_tasks is not None:
            background_tasks.add_task(_run_local, payload)
        else:
            # a running step re-enqueuing itself has no request to attach a background task to
            task = asyncio.get_running_loop().create_task(_run_local(payload))
            _local_tasks.add(task)
            task.add_done_callback(_local_tasks.discard)
        return "local_only"

    def _dispatch_ingest(self, background_tasks: Optional[Any], **fields: Any) -> str:
        payload = _ingest_payload(**fields)
        try:
            return self._dispatch(payload, background_tasks)
        except Exception:
            self._fail_unstarted_ingest(payload["job_id"], payload["project_id"])
            raise

    def _fail_unstarted_ingest(self, job_id: str, project_id: Optional[str]):
        from db import models
        from db.session import SessionLocal

        try:
            # a publish that timed out may still have been accepted, so a job a worker started is left alone
            if not self.jobs.fail_if_pending(job_id, QUEUE_FAILED_MESSAGE):
                return
            with SessionLocal() as db:
                # a retried project can already be complete, and its graph is still good
                db.query(models.Project).filter(
                    models.Project.id == project_id, models.Project.status == "processing"
                ).update({"status": "failed"})
                db.commit()
        except Exception:
            # best effort, so the caller still sees why queueing failed
            logger.exception(f"could not mark job {job_id} failed after it wasn't queued")

    async def request_ingestion(
        self, 
        filename: str, 
        user_id: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Phase 1: Pre-allocate project and S3 key.
        Returns presigned URL for PUT.
        """
        from db.session import SessionLocal
        from db import models
        file_id = str(uuid.uuid4())
        ext = os.path.splitext(filename)[1]
        s3_key = f"uploads/{file_id}{ext}"

        db = SessionLocal()
        project_id = None
        try:
            new_proj = models.Project(
                title=filename, 
                status="processing",
                user_id=user_id,
                # kept here so deleting the project finds the pdf even if ingest never records it
                project_metadata={"s3_key": s3_key},
            )
            db.add(new_proj)
            db.flush()
            project_id = str(new_proj.id)
            db.commit()
        except Exception as e:
            db.rollback()
            raise e
        finally:
            db.close()

        upload_url = self.storage.get_upload_url(s3_key)
        
        return {
            "upload_url": upload_url,
            "s3_key": s3_key,
            "project_id": project_id,
            "filename": filename
        }

    async def finalize_ingestion(
        self,
        project_id: str,
        s3_key: str,
        filename: str,
        llm: LLMKey,
        user_id: Optional[str] = None,
        background_tasks: Optional[Any] = None
    ) -> Dict[str, Any]:
        """
        Phase 2: Once file is in R2, trigger the processing job.
        """
        job_id = str(uuid.uuid4())
        # byok keys never enter job state; they travel only in the queue payload
        metadata = {
            "filename": filename, 
            "s3_key": s3_key,
            "project_id": project_id,
            "user_id": user_id,
        }
        
        # update project metadata with job_id for frontend tracking
        from db.session import SessionLocal
        from db import models
        db = SessionLocal()
        try:
            # locked, so an abandon at the same moment can't leave a project with a running job marked failed
            project = db.query(models.Project).filter(models.Project.id == project_id).with_for_update().first()
            if not project or project.user_id != user_id:
                raise ProjectNotFound(project_id)
            # callers can send the id in uppercase, but jobs are matched to projects by its exact text
            project_id = metadata["project_id"] = str(project.id)
            # the upload can finish after the cleanup gave up on it, and clients stop polling a failed project
            if project.status == "failed":
                project.status = "processing"
            meta = project.project_metadata or {}
            # another user's key would let this project read, and later delete, their file
            if meta.get("s3_key", s3_key) != s3_key:
                raise UserFacingError("this file wasn't uploaded for this project")
            meta["job_id"] = job_id
            project.project_metadata = meta
            from sqlalchemy.orm.attributes import flag_modified
            flag_modified(project, "project_metadata")
            db.commit()
        finally:
            db.close()

        self.jobs.create_job(
            job_id=job_id,
            job_type="ingest_pdf",
            metadata=metadata
        )
        
        msg_id = self._dispatch_ingest(
            background_tasks,
            job_id=job_id,
            project_id=project_id,
            file_key=s3_key,
            user_id=user_id,
            llm=llm,
        )
        
        return {
            "status": "queued",
            "job_id": job_id,
            "msg_id": msg_id,
            "project_id": project_id
        }

    def abandon_upload(self, project_id: str, user_id: str):
        """fails a project whose client couldn't upload the file, unless the upload was finalized after all"""
        from db import models
        from db.session import SessionLocal

        with SessionLocal() as db:
            owned = db.query(models.Project).filter(models.Project.id == project_id, models.Project.user_id == user_id)
            if owned.first() is None:
                raise ProjectNotFound(project_id)
            # the client can lose the reply to a finalize that worked, and then the project has a job
            has_job = db.query(models.Job.id).filter(models.Job.job_metadata["project_id"].astext == project_id).exists()
            owned.filter(
                models.Project.status == "processing",
                # finalize saves the id before the job itself, and a direct upload saves only the job
                models.Project.project_metadata["job_id"].astext.is_(None),
                ~has_job,
            ).update({"status": "failed"}, synchronize_session=False)
            db.commit()

    async def init_ingestion(
        self, 
        filename: str, 
        content: bytes, 
        llm: LLMKey,
        project_id: Optional[str] = None, 
        background_tasks: Optional[Any] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        initializes ingestion process for a new file
        returns job details
        """
        file_id = str(uuid.uuid4())
        ext = os.path.splitext(filename)[1]
        s3_key = f"uploads/{file_id}{ext}"

        # create postgres project if not provided
        if not project_id:
            from db.session import SessionLocal
            from db import models
            db = SessionLocal()
            try:
                new_proj = models.Project(
                    title=filename, 
                    status="processing",
                    user_id=user_id,
                    project_metadata={"s3_key": s3_key},
                )
                db.add(new_proj)
                db.flush()
                project_id = str(new_proj.id)
                db.commit()
            except Exception as e:
                db.rollback()
                raise e
            finally:
                db.close()
        
        # upload to r2
        logger.info(f"uploading the pdf of project {project_id}")
        self.storage.upload_file(content, s3_key)
        logger.success(f"uploaded the pdf of project {project_id}")
        
        # create job record
        job_id = str(uuid.uuid4())
        # byok keys never enter job state (see finalize_ingestion)
        metadata = {
            "filename": filename, 
            "file_id": file_id, 
            "s3_key": s3_key,
            "project_id": project_id,
            "user_id": user_id,
        }
        
        self.jobs.create_job(
            job_id=job_id,
            job_type="ingest_pdf",
            metadata=metadata
        )
        
        msg_id = self._dispatch_ingest(
            background_tasks,
            job_id=job_id,
            project_id=project_id,
            file_key=s3_key,
            user_id=user_id,
            llm=llm,
        )
        
        return {
            "status": "queued",
            "job_id": job_id,
            "msg_id": msg_id,
            "filename": filename
        }

    async def retry_ingestion(
        self, 
        job_id: str, 
        llm: LLMKey,
        background_tasks: Optional[Any] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        re-triggers ingestion for an existing job ID
        looks up the stored job and re-publishes it to the worker
        """
        job = self.jobs.get_job(job_id)
        if not job:
            raise ValueError(f"job {job_id} not found")
        
        metadata = job.get("metadata", {})
        s3_key = metadata.get("s3_key")
        filename = metadata.get("filename", "unknown.pdf")
        
        if not s3_key:
            raise ValueError(f"missing s3_key in job {job_id} metadata")

        if user_id:
            metadata["user_id"] = user_id
        # scrub keys left by jobs created before they stopped being stored
        for field in BYOK_FIELDS:
            metadata.pop(field, None)

        self.jobs.create_job(job_id=job_id, job_type="ingest_pdf", metadata=metadata)

        # reset job status
        self.jobs.update_progress(job_id, "pending", 0)
        
        msg_id = self._dispatch_ingest(
            background_tasks,
            job_id=job_id,
            project_id=metadata.get("project_id"),
            file_key=s3_key,
            user_id=metadata.get("user_id"),
            llm=llm,
        )
        
        return {
            "status": "re-queued",
            "job_id": job_id,
            "msg_id": msg_id,
            "filename": filename
        }

    async def trigger_export(
        self, 
        project_id: str, 
        user_id: str,
        llm: LLMKey,
        background_tasks: Optional[Any] = None,
        hold_token: Optional[str] = None,
    ) -> str:
        """
        triggers the vault export process by publishing a prepare_export task
        """
        payload = {
            "action": "prepare_export",
            "project_id": project_id,
            "user_id": user_id,
            **llm.payload_fields(),
            # the export hold this step may claim; see services.export_hold
            "export_token": hold_token,
        }
        msg_id = self._dispatch(payload, background_tasks)
        
        return msg_id


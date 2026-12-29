"""async job state, stored in postgres."""

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, or_, update
from sqlalchemy.orm.attributes import flag_modified

from core.errors import QUEUE_FAILED_MESSAGE
from db import models
from db.session import SessionLocal

logger = logging.getLogger(__name__)

TERMINAL_STATUSES = ("completed", "failed")
# an ingest's progress as each of these steps starts; the project list reads the step back from it
FINDING_CONCEPTS_PROGRESS = 60
LINKING_CONCEPTS_PROGRESS = 80

# neon's free tier is 0.5 GB and job rows carry graph previews, so old ones are pruned
JOB_RETENTION = timedelta(days=7)


def _serialize(job: models.Job) -> dict[str, Any]:
    return {
        "id": job.id,
        "type": job.job_type,
        "status": job.status,
        "progress": job.progress,
        "created_at": job.created_at,
        "updated_at": job.updated_at,
        "metadata": job.job_metadata or {},
        "result": job.result,
    }


class PostgresJobService:
    """job state in the pipeline's own database, reusing its pooled connection"""

    def create_job(self, job_id: str, job_type: str, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
        db = SessionLocal()
        try:
            job = models.Job(id=job_id, job_type=job_type, status="pending", progress=0, job_metadata=metadata or {})
            db.add(job)

            cutoff = datetime.now(UTC) - JOB_RETENTION
            db.execute(delete(models.Job).where(models.Job.updated_at < cutoff))
            db.commit()
            return _serialize(job)
        finally:
            db.close()

    def update_metadata(self, job_id: str, updates: dict[str, Any]):
        db = SessionLocal()
        try:
            job = db.get(models.Job, job_id)
            if job is None:
                return
            merged = dict(job.job_metadata or {})
            merged.update(updates)
            job.job_metadata = merged
            flag_modified(job, "job_metadata")
            db.commit()
        finally:
            db.close()

    def update_progress(
        self,
        job_id: str,
        status: str,
        progress: int | None = None,
        details: dict[str, Any] | None = None,
    ):
        db = SessionLocal()
        try:
            job = db.get(models.Job, job_id)
            if job is None:
                return
            job.status = status
            # set even when nothing else changes, since a job with an old time is treated as dead
            job.updated_at = func.now()
            if progress is not None:
                job.progress = progress
            if details and status in TERMINAL_STATUSES:
                job.result = details
            # failed jobs keep the cache so a retry can skip extraction
            if status == "completed":
                job.extraction_cache = None
            db.commit()
        finally:
            db.close()

    def start(self, job_id: str, progress: int) -> bool:
        """false when the user was told this job couldn't be queued, so running it could pay for the same pdf twice"""
        db = SessionLocal()
        try:
            # one statement, so a job is either started or failed by fail_if_pending, never both
            started = db.execute(
                update(models.Job)
                .where(
                    models.Job.id == job_id,
                    or_(
                        models.Job.status != "failed",
                        models.Job.result["error"].astext.is_distinct_from(QUEUE_FAILED_MESSAGE),
                    ),
                )
                .values(status="processing", progress=progress, updated_at=func.now())
            )
            db.commit()
            # a deleted job wasn't refused; the caller finds it missing
            return started.rowcount == 1 or db.get(models.Job, job_id) is None
        finally:
            db.close()

    def fail_if_pending(self, job_id: str, reason: str) -> bool:
        """fails a job no worker has started, in one statement so a worker starting now isn't overwritten"""
        db = SessionLocal()
        try:
            failed = db.execute(
                update(models.Job)
                .where(models.Job.id == job_id, models.Job.status == "pending")
                .values(status="failed", result={"error": reason})
            )
            db.commit()
            return failed.rowcount == 1
        finally:
            db.close()

    def set_extraction_cache(self, job_id: str, data: Any):
        db = SessionLocal()
        try:
            job = db.get(models.Job, job_id)
            if job is None:
                return
            job.extraction_cache = data
            db.commit()
            logger.info(f"cached extraction results for job {job_id}")
        finally:
            db.close()

    def get_extraction_cache(self, job_id: str) -> Any | None:
        db = SessionLocal()
        try:
            job = db.get(models.Job, job_id)
            if job is None or job.extraction_cache is None:
                return None
            return job.extraction_cache
        finally:
            db.close()

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        db = SessionLocal()
        try:
            job = db.get(models.Job, job_id)
            return _serialize(job) if job else None
        finally:
            db.close()


def get_job_service():
    return PostgresJobService()

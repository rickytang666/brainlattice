"""deletes a project with everything stored for it: its files, its job records and its database rows."""

import logging
import re
from datetime import timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from core.errors import UserFacingError
from db import models
from services import export_hold
from services.job_service import TERMINAL_STATUSES
from services.queue_service import DISPATCH_DEADLINE_SECONDS
from services.storage_service import export_key, get_storage_service

logger = logging.getLogger(__name__)

# clients send the upload's key back to us, so a key we wouldn't have made is never deleted
_UPLOAD_KEY = re.compile(r"uploads/[0-9a-f-]{36}[^/]*")

# a project with no job for longer than this was abandoned before its upload finished
UPLOAD_WINDOW = timedelta(minutes=10)


def delete_project(db: Session, project: models.Project):
    if _is_ingesting(db, project):
        raise UserFacingError("The project is still processing. Try again once it finishes.")
    project_id = str(project.id)
    # holding the export hold also keeps a new export from uploading a zip halfway through the delete
    hold = export_hold.acquire(db, project_id)
    if hold is None:
        raise UserFacingError("The project is being exported or deleted. Try again shortly.")
    renewing = export_hold.start_renewing(project_id, hold)
    try:
        storage = get_storage_service()
        # files go first: if storage fails, the rows naming them survive and the user can delete again
        for key in _file_keys(db, project):
            storage.delete_file(key)
        db.query(models.Job).filter(_is_job_of(project_id)).delete(synchronize_session=False)
        db.delete(project)
        db.commit()
        logger.info(f"deleted project {project_id}")
    except Exception:
        db.rollback()
        export_hold.release(db, project_id, hold)
        raise
    finally:
        renewing.set()


def _is_ingesting(db: Session, project: models.Project) -> bool:
    # not project.status alone: it stays "processing" when a worker dies, and "failed" while a retry is queued
    live_job = db.query(models.Job.id).filter(
        _is_job_of(str(project.id)),
        models.Job.status.notin_(TERMINAL_STATUSES),
        models.Job.updated_at > func.now() - timedelta(seconds=DISPATCH_DEADLINE_SECONDS),
    )
    upload_in_progress = db.query(models.Project.id).filter(
        models.Project.id == project.id,
        models.Project.status == "processing",
        models.Project.project_metadata["job_id"].astext.is_(None),
        models.Project.created_at > func.now() - UPLOAD_WINDOW,
    )
    return live_job.first() is not None or upload_in_progress.first() is not None


def _is_job_of(project_id: str):
    return models.Job.job_metadata["project_id"].astext == project_id


def _file_keys(db: Session, project: models.Project) -> set[str]:
    # projects from before the key was saved on the project have it only on a file row or a job
    uploads = {(project.project_metadata or {}).get("s3_key")}
    uploads |= {key for (key,) in db.query(models.File.s3_path).filter(models.File.project_id == project.id)}
    job_keys = db.query(models.Job.job_metadata["s3_key"].astext).filter(_is_job_of(str(project.id)))
    uploads |= {key for (key,) in job_keys}
    return {key for key in uploads if key and _UPLOAD_KEY.fullmatch(key)} | {export_key(project.id)}

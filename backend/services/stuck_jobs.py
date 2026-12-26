"""marks ingests and exports failed when their worker died without recording it, for example out of memory."""
import logging
import threading
import time
from datetime import timedelta
from typing import Dict

from sqlalchemy import String, cast, exists, func, or_, text, update
from sqlalchemy.orm import Session

from core.config import get_settings
from core.errors import UserFacingError
from core.logger import log_job_failed, task_log_fields
from db import models
from db.session import SessionLocal
from services.job_service import TERMINAL_STATUSES
from services.queue_service import DISPATCH_DEADLINE_SECONDS

settings = get_settings()
logger = logging.getLogger(__name__)

# every attempt saves something when it starts and is cut off at the deadline; the rest covers the queue's wait between attempts
STUCK_AFTER = timedelta(seconds=DISPATCH_DEADLINE_SECONDS) + timedelta(minutes=15)

# clients poll every couple of seconds, so without a gap every poll would run the queries
CHECK_EVERY_SECONDS = 300
# cloud run can pause the server mid-check; postgres then drops the check, so its row locks can't block a user
PAUSED_CHECK_LIMIT = "5s"

INGEST_STOPPED_MESSAGE = "processing stopped before it finished. please try again."
EXPORT_STOPPED_MESSAGE = "the export stopped before it finished. export again to continue from the notes already written."

Project, Job = models.Project, models.Job


class WorkerDied(UserFacingError):
    """a job or export that no worker is running anymore"""


_check_lock = threading.Lock()
_next_check = 0.0


def check_in_background():
    """called when a client asks for progress; returns at once, and failures only reach the logs"""
    global _next_check
    # without a queue, jobs run in-process with no time limit, so a silent one may still be alive
    if not settings.CLOUD_TASKS_QUEUE:
        return
    with _check_lock:
        now = time.monotonic()
        if now < _next_check:
            return
        _next_check = now + CHECK_EVERY_SECONDS
    try:
        threading.Thread(target=_check, daemon=True).start()
    except RuntimeError:
        # out of threads or memory; the user's request can still be answered
        logger.warning("could not start the check for stuck jobs", exc_info=True)


def _check():
    try:
        fail_stuck_jobs()
    except Exception:
        logger.warning("could not check for stuck jobs", exc_info=True)


def fail_stuck_jobs() -> Dict[str, int]:
    with SessionLocal() as db:
        db.execute(text(f"set local idle_in_transaction_session_timeout = '{PAUSED_CHECK_LIMIT}'"))
        # jobs first, so a project whose only job just failed no longer counts as having a live one
        ingests = _fail_ingests(db)
        projects = _fail_projects(db, [project_id for _, project_id in ingests])
        exports = _fail_exports(db)
        db.commit()

    for job_id, project_id in ingests:
        _log_failure(INGEST_STOPPED_MESSAGE, action="ingest", job_id=job_id, project_id=project_id)
    for project_id in exports:
        _log_failure(EXPORT_STOPPED_MESSAGE, action="prepare_export", project_id=project_id)
    for project_id in projects - {project_id for _, project_id in ingests}:
        # not a job failure: usually the browser was closed before the upload finished
        logger.warning(f"project {project_id} was processing without a running job, marked it failed")

    return {"ingests": len(ingests), "exports": len(exports), "projects": len(projects)}


def _is_stale(last_change):
    return last_change < func.now() - STUCK_AFTER


def _fail_ingests(db: Session) -> list[tuple[str, str]]:
    # one statement, so a job a worker picks up at this moment isn't overwritten
    failed = db.execute(
        update(Job)
        .where(Job.status.notin_(TERMINAL_STATUSES), _is_stale(Job.updated_at))
        .values(status="failed", result={"error": INGEST_STOPPED_MESSAGE})
        .returning(Job.id, Job.job_metadata["project_id"].astext)
        .execution_options(synchronize_session=False)
    )
    return [(job_id, project_id) for job_id, project_id in failed]


def _fail_projects(db: Session, of_failed_jobs: list[str]) -> set[str]:
    has_live_job = exists().where(
        Job.job_metadata["project_id"].astext == cast(Project.id, String),
        Job.status.notin_(TERMINAL_STATUSES),
    )
    failed = db.execute(
        update(Project)
        .where(
            Project.status == "processing",
            # a rename or sign-in also updates the project row, so its age alone can't show that the job died
            or_(_is_stale(Project.updated_at), cast(Project.id, String).in_(of_failed_jobs)),
            ~has_live_job,
        )
        .values(status="failed")
        .returning(Project.id)
        .execution_options(synchronize_session=False)
    )
    return {str(project_id) for (project_id,) in failed}


def _fail_exports(db: Session) -> list[str]:
    # a running export keeps renewing its hold, so the hold's end shows when it was last alive
    last_alive = func.coalesce(Project.export_hold_until, Project.updated_at)
    stuck = (
        db.query(Project)
        .filter(Project.project_metadata["export"]["status"].astext.in_(("pending", "generating")), _is_stale(last_alive))
        .with_for_update(skip_locked=True)
        .all()
    )
    for project in stuck:
        metadata = project.project_metadata
        failed = {**metadata["export"], "status": "failed", "error": EXPORT_STOPPED_MESSAGE, "retrying": False}
        project.project_metadata = {**metadata, "export": failed}
        # otherwise a late delivery could restart it, and spend the user's ai credit, after they were told it failed
        project.export_hold_token = project.export_hold_until = None
    return [str(project.id) for project in stuck]


def _log_failure(message: str, **fields: str):
    with task_log_fields(**fields):
        try:
            # raised so the entry has a traceback, which error reporting needs to pick it up
            raise WorkerDied(message)
        except WorkerDied as e:
            log_job_failed(e)

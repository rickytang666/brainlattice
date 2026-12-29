"""worker endpoint invoked by cloud tasks."""

import logging
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel

from core.config import get_settings
from core.errors import describe_error, is_transient
from core.logger import log_job_failed, task_log_fields
from services import task_runner

router = APIRouter()
settings = get_settings()
logger = logging.getLogger(__name__)


class WorkerTask(BaseModel):
    action: str = "ingest"
    job_id: str | None = None
    file_key: str | None = None
    project_id: str | None = None
    user_id: str | None = None
    llm_provider: str | None = None
    llm_api_key: str | None = None
    export_token: str | None = None


# sync so fastapi runs it in a threadpool; google cert fetching is blocking http
def verify_task_caller(
    authorization: str | None = Header(None, alias="Authorization"),
) -> bool:
    """reject any caller that isn't our cloud tasks queue"""
    expected_sa = settings.CLOUD_TASKS_INVOKER_SA
    if not expected_sa:
        # fail closed: a configured queue with no invoker SA means an open worker
        if settings.CLOUD_TASKS_QUEUE:
            logger.error("CLOUD_TASKS_INVOKER_SA unset while a queue is configured")
            raise HTTPException(status_code=503, detail="worker auth misconfigured")
        logger.warning("worker auth disabled; no queue configured (local dev)")
        return True

    # google-auth skips the audience check when audience is None
    if not settings.WORKER_PUBLIC_URL:
        logger.error("WORKER_PUBLIC_URL unset; cannot verify token audience")
        raise HTTPException(status_code=503, detail="worker auth misconfigured")

    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(status_code=401, detail="unauthorized")

    try:
        from google.auth.transport import requests as google_requests
        from google.oauth2 import id_token

        claims = id_token.verify_oauth2_token(token, google_requests.Request(), audience=settings.WORKER_PUBLIC_URL)
    except Exception as e:  # noqa: BLE001 (a forged token that crashes the parser would get a 500 instead of a 401)
        # the type only, since google's message for a malformed token quotes the token
        logger.warning(f"rejected worker token: {type(e).__name__}")
        raise HTTPException(status_code=401, detail="unauthorized")

    if claims.get("email") != expected_sa or not claims.get("email_verified"):
        logger.warning(f"worker token has unexpected subject: {claims.get('email')}")
        raise HTTPException(status_code=401, detail="unauthorized")

    return True


@router.post("/worker")
async def run_task(
    task: WorkerTask,
    authorized: bool = Depends(verify_task_caller),
    retry_count: str | None = Header(None, alias="X-CloudTasks-TaskRetryCount"),
) -> dict[str, Any]:
    with task_log_fields(
        action=task.action,
        job_id=task.job_id,
        project_id=task.project_id,
        retry_count=_attempt(retry_count),
    ):
        return await _handle(task, retry_count)


async def _handle(task: WorkerTask, retry_count: str | None) -> dict[str, Any]:
    # never log the task body: it carries byok api keys
    logger.info(f"worker job={task.job_id} action={task.action} retry_count={retry_count}")
    _validate(task)
    retry_pending = _retry_pending(retry_count)

    try:
        result = await _dispatch(task, retry_pending, _attempt(retry_count))
    except Exception as e:
        reason = describe_error(e)
        # cloud tasks retries any non-2xx, so only failures the next attempt can fix get a 500
        if is_transient(e) and retry_pending:
            logger.warning(f"attempt failed, the queue will retry: {reason}", exc_info=True)
            raise HTTPException(status_code=500, detail="transient failure, retry")
        log_job_failed(e)
        _record_failure(task, reason)
        return {"status": "failed", "error": reason}

    result = result or {}
    # an export records its own failure and returns instead of raising
    status = "failed" if result.get("export_status") == "failed" else "completed"
    return {"status": status, **result}


def _attempt(retry_count: str | None) -> int:
    """cloud tasks' retry count for this delivery, 0 without its header (local dev)"""
    try:
        return max(int(retry_count), 0)
    except (TypeError, ValueError):
        return 0


def _retry_pending(retry_count: str | None) -> bool:
    """whether cloud tasks will deliver this task again; without its header (local dev) nothing retries"""
    try:
        retries_so_far = int(retry_count)
    except (TypeError, ValueError):
        return False
    return retries_so_far + 1 < settings.CLOUD_TASKS_MAX_ATTEMPTS


def _validate(task: WorkerTask):
    if task.action == "ingest":
        if not task.job_id or not task.file_key:
            raise HTTPException(status_code=400, detail="missing job_id or file_key")
    elif task.action == "prepare_export":
        if not task.project_id:
            raise HTTPException(status_code=400, detail="missing project_id")
    else:
        raise HTTPException(status_code=400, detail=f"unknown action: {task.action}")


async def _dispatch(task: WorkerTask, retry_pending: bool, attempt: int = 0) -> dict[str, Any] | None:
    return await task_runner.run_task(task.model_dump(), retry_pending, attempt)


def _record_failure(task: WorkerTask, reason: str):
    task_runner.record_failure(task.model_dump(), reason)

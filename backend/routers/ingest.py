from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException

from core.auth import BYOK_FIELDS
from core.config import get_settings
from core.dependencies import UserContext, get_user_context
from core.errors import http_errors, shown_failure_reason, to_http_error
from schemas.ingest import AbandonUploadRequest, FinalizeUploadRequest, RequestUploadRequest
from services import stuck_jobs
from services.job_service import get_job_service
from services.llm.key_check import check_llm_key

router = APIRouter()
settings = get_settings()


@router.post("/ingest/request-upload")
async def request_upload(request: RequestUploadRequest, context: UserContext = Depends(get_user_context)):
    """get a signed URL to upload the PDF to, and the ID of its new project"""
    with http_errors("upload request"):
        # before the project row exists, so a bad key leaves nothing behind
        await check_llm_key(context.llm)
        from services.task_orchestrator import TaskOrchestrator

        orchestrator = TaskOrchestrator()
        result = await orchestrator.request_ingestion(request.filename, user_id=context.user_id)
        return result


@router.post("/ingest/finalize-upload")
async def finalize_upload(
    background_tasks: BackgroundTasks, request: FinalizeUploadRequest, context: UserContext = Depends(get_user_context)
):
    """start processing a PDF once it has been uploaded to the signed URL"""
    from services.task_orchestrator import ProjectNotFound, TaskOrchestrator

    try:
        llm = await check_llm_key(context.llm)
        orchestrator = TaskOrchestrator()
        result = await orchestrator.finalize_ingestion(
            project_id=request.project_id,
            s3_key=request.s3_key,
            filename=request.filename,
            background_tasks=background_tasks,
            user_id=context.user_id,
            llm=llm,
        )
        return result
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    except Exception as e:  # noqa: BLE001 (anything not caught here reaches the client as a bare 500 with no reason)
        raise to_http_error(e, "finalize")


@router.post("/ingest/abandon-upload")
def abandon_upload(request: AbandonUploadRequest, context: UserContext = Depends(get_user_context)):
    """marks a project failed when its file never arrived. a project that is already being processed is left alone."""
    from services.task_orchestrator import ProjectNotFound, TaskOrchestrator

    try:
        TaskOrchestrator().abandon_upload(str(request.project_id), user_id=context.user_id)
        return {"success": True}
    except ProjectNotFound:
        raise HTTPException(status_code=404, detail="Project not found")
    except Exception as e:  # noqa: BLE001 (anything not caught here reaches the client as a bare 500 with no reason)
        raise to_http_error(e, "abandon upload")


def _get_owned_job(job_id: str, user_id: str) -> dict:
    job = get_job_service().get_job(job_id)
    # 404 rather than 403 for a non-owner: don't confirm the job exists
    if not job or (job.get("metadata") or {}).get("user_id") != user_id:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.get("/ingest/status/{job_id}")
async def get_status(job_id: str, context: UserContext = Depends(get_user_context)):
    """check job status. only the job's owner may read it."""
    stuck_jobs.check_in_background()
    job = _get_owned_job(job_id, context.user_id)
    metadata = job.get("metadata") or {}

    # strip keys left on jobs created before they stopped being stored
    safe_metadata = {k: v for k, v in metadata.items() if k not in BYOK_FIELDS}
    shown = {**job, "metadata": safe_metadata}
    if job["status"] == "failed":
        shown["result"] = {"error": shown_failure_reason((job.get("result") or {}).get("error"))}
    elif job["status"] != "completed":
        # a failed job that runs again still holds its old raw error
        shown["result"] = None
    return shown

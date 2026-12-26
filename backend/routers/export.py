import logging
from fastapi import APIRouter, HTTPException, Depends, BackgroundTasks
from core.errors import to_http_error
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified
from db.session import get_db
from db import models
from core.dependencies import get_user_context, UserContext
from core.llm_key import require_llm_key
from services import export_hold, stuck_jobs

logger = logging.getLogger(__name__)
router = APIRouter()

@router.post("/project/{project_id}/export/obsidian")
async def trigger_obsidian_export(
    project_id: str,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """trigger the asynchronous obsidian vault export process"""
    hold_token = None
    try:
        project = db.query(models.Project).filter(
            models.Project.id == project_id,
            models.Project.user_id == context.user_id
        ).first()
        if not project:
            raise HTTPException(status_code=404, detail="project not found")

        llm = require_llm_key(context.llm)
        hold_token = export_hold.acquire(db, project_id)
        if hold_token is None:
            # a double click or a second client: report the running export instead of starting another chain
            return {
                "success": True,
                "message": "export already running",
                "already_running": True,
                "export": (project.project_metadata or {}).get("export", {"status": "none"}),
            }

        # update metadata status
        metadata = project.project_metadata or {}
        metadata["export"] = {
            "status": "pending",
            "progress": 0,
            "message": "export requested..."
        }
        project.project_metadata = metadata
        flag_modified(project, "project_metadata")
        db.commit()

        # trigger background worker
        from services.task_orchestrator import QUEUE_FAILED_MESSAGE, TaskOrchestrator
        try:
            await TaskOrchestrator().trigger_export(
                project_id=project_id,
                user_id=context.user_id,
                llm=llm,
                background_tasks=background_tasks,
                hold_token=hold_token,
            )
        except Exception:
            _fail_pending_quietly(project_id, QUEUE_FAILED_MESSAGE)
            raise

        return {"success": True, "message": "export triggered", "already_running": False}
    except Exception as e:
        db.rollback()
        if hold_token:
            _release_quietly(db, project_id, hold_token)
        raise to_http_error(e, "export trigger")


def _fail_pending_quietly(project_id: str, reason: str):
    from services.export_processor import fail_pending_export

    # otherwise the ui keeps polling an export that will never start
    try:
        fail_pending_export(project_id, reason)
    except Exception:
        logger.exception(f"could not mark the export of project {project_id} failed")


def _release_quietly(db: Session, project_id: str, hold_token: str):
    # an unreleased hold only lapses after HOLD_SECONDS, blocking re-export until then
    try:
        export_hold.release(db, project_id, hold_token)
    except Exception:
        db.rollback()
        logger.exception(f"could not release the export hold on project {project_id}")

@router.get("/project/{project_id}/export/status")
async def get_export_status(
    project_id: str,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """get current status of obsidian export"""
    stuck_jobs.check_in_background()
    try:
        project = db.query(models.Project).filter(
            models.Project.id == project_id,
            models.Project.user_id == context.user_id
        ).first()
        if not project:
            raise HTTPException(status_code=404, detail="project not found")

        metadata = project.project_metadata or {}
        return metadata.get("export", {"status": "none"})
    except Exception as e:
        raise to_http_error(e, "status")

@router.get("/project/{project_id}/export/download")
async def download_obsidian_export(
    project_id: str,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """get signed download URL for the obsidian vault zip"""
    try:
        project = db.query(models.Project).filter(
            models.Project.id == project_id,
            models.Project.user_id == context.user_id
        ).first()
        if not project:
            raise HTTPException(status_code=404, detail="project not found")

        metadata = project.project_metadata or {}
        export_meta = metadata.get("export", {})
        
        if export_meta.get("status") != "complete":
            raise HTTPException(status_code=400, detail="export not ready")

        file_key = export_meta.get("download_url")
        if not file_key:
            raise HTTPException(status_code=404, detail="export file not found")

        from services.storage_service import get_storage_service
        storage = get_storage_service()
        download_url = storage.get_download_url(file_key)

        return {"download_url": download_url}
    except Exception as e:
        raise to_http_error(e, "download")

"""runs one worker task payload; the /worker route and the in-process fallback share it."""
import asyncio
import logging
from typing import Any, Dict, Optional

from core.llm_key import read_llm_key
from services.job_service import get_job_service

logger = logging.getLogger(__name__)


async def run_task(payload: Dict[str, Any], retry_pending: bool = False, attempt: int = 0) -> Optional[Dict[str, Any]]:
    # off the event loop: a fresh server's first job loads its code here, which takes over 10 seconds on cloud run
    processor = await asyncio.to_thread(_build_processor, payload, retry_pending, attempt)
    return await processor.process()


def _build_processor(payload: Dict[str, Any], retry_pending: bool, attempt: int):
    action = payload.get("action", "ingest")
    llm = read_llm_key(payload.get("llm_provider"), payload.get("llm_api_key"))
    if action == "ingest":
        from services.ingestion_processor import IngestionProcessor

        return IngestionProcessor(
            job_id=payload.get("job_id"),
            file_key=payload.get("file_key"),
            llm=llm,
            user_id=payload.get("user_id"),
            retry_pending=retry_pending,
        )

    if action == "prepare_export":
        from services.export_processor import ExportProcessor

        return ExportProcessor(
            project_id=payload.get("project_id"),
            user_id=payload.get("user_id"),
            llm=llm,
            retry_pending=retry_pending,
            hold_token=payload.get("export_token"),
            attempt=attempt,
        )

    raise ValueError(f"unknown action: {action}")


def record_failure(payload: Dict[str, Any], reason: str):
    """mark the job failed unless the processor already recorded a more specific error"""
    action = payload.get("action", "ingest")
    try:
        if action == "ingest":
            jobs = get_job_service()
            job = jobs.get_job(payload.get("job_id"))
            if job and job.get("status") != "failed":
                jobs.update_progress(payload.get("job_id"), "failed", details={"error": reason})
        else:
            from services.export_processor import mark_export_failed

            mark_export_failed(payload.get("project_id"), reason)
    except Exception:
        logger.exception(f"could not record failure for job={payload.get('job_id')} action={action}")

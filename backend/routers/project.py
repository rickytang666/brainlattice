import asyncio
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Depends, Query
from core.errors import shown_failure_reason, to_http_error
from core.dependencies import get_user_context, UserContext
from core.auth import is_anonymous_id
from core.llm_key import LLMKey, require_llm_key
from sqlalchemy import func
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified
from db.session import get_db
from db import models
from schemas.project import ProjectSaveRequest, ProjectSaveResponse, ProjectGetResponse, UpdateTitleRequest, ProjectTransferRequest, ProjectTransferResponse
from services import project_deletion, stuck_jobs

logger = logging.getLogger(__name__)
router = APIRouter()

@router.get("/whoami")
async def whoami(
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """get current user info and usage stats"""
    try:
        project_count = db.query(models.Project).filter(
            models.Project.user_id == context.user_id
        ).count()
        
        return {
            "user_id": context.user_id,
            "project_count": project_count,
            "success": True
        }
    except Exception as e:
        raise to_http_error(e, "whoami")


@router.post("/project/save", response_model=ProjectSaveResponse)
async def save_project(
    request: ProjectSaveRequest,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """save project metadata to postgres"""
    try:
        project = models.Project(
            title=request.title,
            status="complete",
            user_id=context.user_id if context.user_id else None
        )
        db.add(project)
        db.commit()
        db.refresh(project)
        
        return ProjectSaveResponse(project_id=str(project.id), success=True)
    except Exception as e:
        db.rollback()
        raise to_http_error(e, "save")

STEP_NAMES = ("reading_pdf", "finding_concepts", "linking_concepts")
VAULT_STATES = {"pending": "exporting", "generating": "exporting", "complete": "ready", "failed": "failed"}


def _step(job) -> dict:
    """which of the three steps an ingest is on, from the progress it saves as it goes"""
    number = 1 if job.progress < 60 else 2 if job.progress < 80 else 3
    counted = number == 2 and job.parts_done is not None and job.parts_total is not None
    return {
        "number": number,
        "of": len(STEP_NAMES),
        "name": STEP_NAMES[number - 1],
        "parts_done": int(job.parts_done) if counted else None,
        "parts_total": int(job.parts_total) if counted else None,
    }


def _vault(export_status, failed_notes) -> dict:
    state = VAULT_STATES.get(export_status, "not_exported")
    return {"state": state, "failed_notes": int(failed_notes or 0) if state == "ready" else 0}


@router.get("/projects/list")
async def list_all_projects(
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """list all projects for the caller, with live job progress"""
    stuck_jobs.check_in_background()
    try:
        # clients poll this every 2 seconds, so it reads single values, never a whole json column, in at most 3 queries
        metadata = models.Project.project_metadata
        projects = db.query(
            models.Project.id,
            models.Project.title,
            models.Project.status,
            models.Project.created_at,
            metadata["job_id"].astext.label("job_id"),
            metadata["export"]["status"].astext.label("export_status"),
            metadata["export"]["failed_notes"].astext.label("failed_notes"),
        ).filter(
            models.Project.user_id == context.user_id
        ).order_by(models.Project.created_at.desc()).all()

        job_ids = [p.job_id for p in projects if p.job_id and p.status in ("processing", "failed")]
        jobs = {
            job.id: job
            for job in db.query(
                models.Job.id,
                models.Job.status,
                models.Job.progress,
                models.Job.job_metadata["message"].astext.label("message"),
                models.Job.job_metadata["extraction_done"].astext.label("parts_done"),
                models.Job.job_metadata["extraction_chunks"].astext.label("parts_total"),
                models.Job.result["error"].astext.label("error"),
            ).filter(models.Job.id.in_(job_ids)).all()
        } if job_ids else {}

        complete_ids = [p.id for p in projects if p.status == "complete"]
        concept_counts = dict(
            db.query(models.GraphNode.project_id, func.count())
            .filter(models.GraphNode.project_id.in_(complete_ids))
            .group_by(models.GraphNode.project_id)
            .all()
        ) if complete_ids else {}

        formatted = []
        now = datetime.now(timezone.utc)

        for p in projects:
            base_p = {
                "id": str(p.id), 
                "title": p.title, 
                "status": p.status, 
                "created_at": p.created_at
            }
            job = jobs.get(p.job_id)

            if p.status == "processing":
                if p.job_id:
                    if job:
                        base_p["progress"] = job.progress
                        if job.message:
                            base_p["message"] = job.message
                        
                        # job failed but the project row hasn't caught up yet
                        if job.status == "failed":
                            base_p["status"] = "failed"
                else:
                    # check if project is stale (pre-allocated but phase 3 never reached)
                    # if older than the upload window with no job_id, mark as failed
                    if p.created_at:
                        # normalize created_at to utc if naive
                        p_created = p.created_at
                        if p_created.tzinfo is None:
                            p_created = p_created.replace(tzinfo=timezone.utc)
                            
                        if (now - p_created) > project_deletion.UPLOAD_WINDOW:
                            base_p["status"] = "failed"

            status = base_p["status"]
            complete = status == "complete"
            failed_job = job if job and job.status == "failed" else None
            base_p["concept_count"] = concept_counts.get(p.id, 0) if complete else None
            base_p["vault"] = _vault(p.export_status, p.failed_notes) if complete else None
            base_p["step"] = _step(job) if status == "processing" and job else None
            base_p["error"] = shown_failure_reason(failed_job and failed_job.error) if status == "failed" else None

            formatted.append(base_p)
            
        return formatted
    except Exception as e:
        raise to_http_error(e, "list")

@router.get("/project/{project_id}", response_model=ProjectGetResponse)
async def get_project(
    project_id: str,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """get project data"""
    try:
        project = db.query(models.Project).filter(
            models.Project.id == project_id,
            models.Project.user_id == context.user_id
        ).first()
        if project:
            # format response
            return ProjectGetResponse(
                project_data={
                    "id": str(project.id),
                    "title": project.title,
                    "status": project.status,
                    "created_at": project.created_at
                },
                success=True
            )
        raise HTTPException(status_code=404, detail="not found")
    except Exception as e:
        raise to_http_error(e, "get")

@router.patch("/project/{project_id}/title")
async def update_title(
    project_id: str,
    request: UpdateTitleRequest,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """update project title"""
    try:
        project = db.query(models.Project).filter(
            models.Project.id == project_id,
            models.Project.user_id == context.user_id
        ).first()
        if project:
            project.title = request.title
            db.commit()
            return {"success": True, "message": "updated"}
        raise HTTPException(status_code=404, detail="not found")
    except Exception as e:
        db.rollback()
        raise to_http_error(e, "update")

@router.delete("/project/{project_id}")
def delete_project(
    project_id: str,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """delete project"""
    try:
        project = db.query(models.Project).filter(
            models.Project.id == project_id,
            models.Project.user_id == context.user_id
        ).first()
        if project:
            project_deletion.delete_project(db, project)
            return {"success": True, "message": "deleted"}
        raise HTTPException(status_code=404, detail="not found")
    except Exception as e:
        db.rollback()
        raise to_http_error(e, "delete")

@router.get("/project/{project_id}/graph")
async def get_project_graph(
    project_id: str,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """get project graph data"""
    try:
        project = db.query(models.Project).filter(
            models.Project.id == project_id,
            models.Project.user_id == context.user_id
        ).first()
        if not project:
            raise HTTPException(status_code=404, detail="project not found or unauthorized")

        nodes = db.query(models.GraphNode).filter(models.GraphNode.project_id == project_id).all()
        
        formatted_nodes = []
        for n in nodes:
            formatted_nodes.append({
                "id": str(n.concept_id),
                "aliases": n.aliases or [],
                "outbound_links": n.outbound_links or [],
                "inbound_links": n.inbound_links or [],
                "content": n.content,
                "metadata": n.node_metadata or {}
            })
            
        return {"nodes": formatted_nodes}
    except Exception as e:
        raise to_http_error(e, "graph get")

def _build_note_service(llm: LLMKey):
    # imported on first use, off the event loop: loading the ai libraries takes seconds on a fresh server
    from services.llm.note_service import NodeNoteService

    return NodeNoteService(llm)


@router.get("/project/{project_id}/node/{concept_id}/note")
async def get_node_note(
    project_id: str,
    concept_id: str,
    regenerate: bool = Query(False, description="force regenerate note, ignore cache"),
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """get or generate note for a specific node"""
    try:
        project = db.query(models.Project).filter(
            models.Project.id == project_id,
            models.Project.user_id == context.user_id
        ).first()
        if not project:
            raise HTTPException(status_code=404, detail="project not found or unauthorized")

        node = db.query(models.GraphNode).filter(
            models.GraphNode.project_id == project_id,
            models.GraphNode.concept_id == concept_id
        ).first()
        
        if not node:
            raise HTTPException(status_code=404, detail="node not found")
            
        if node.content and not regenerate:
            return {
                "concept_id": concept_id, 
                "content": node.content, 
                "outbound_links": node.outbound_links or [],
                "cached": True
            }
            
        # generate note (RAG always, no cache)
        note_service = await asyncio.to_thread(_build_note_service, require_llm_key(context.llm))

        # off the event loop: it runs the local embedding model and opens its own session
        (context_chunks,) = await asyncio.to_thread(note_service.prepare_contexts, project_id, [concept_id])
        valid_ids = {
            cid for (cid,) in db.query(models.GraphNode.concept_id).filter(
                models.GraphNode.project_id == project_id
            ).all()
        }
        note_content = await note_service.generate_note(
            concept_id,
            context_chunks,
            valid_ids,
            outbound_links=node.outbound_links,
        )
        
        # persist generated note
        node.content = note_content
        db.commit()
        logger.info(f"generated note for {concept_id} in project {project_id}")
        
        return {
            "concept_id": concept_id, 
            "content": note_content, 
            "outbound_links": node.outbound_links or [],
            "cached": False
        }
        
    except Exception as e:
        db.rollback()
        raise to_http_error(e, "note generation")

@router.post("/project/transfer", response_model=ProjectTransferResponse)
async def transfer_projects(
    request: ProjectTransferRequest,
    db: Session = Depends(get_db),
    context: UserContext = Depends(get_user_context)
):
    """claim an anonymous session's projects for the signed-in caller"""
    try:
        # the caller must hold a verified session, and may only claim for itself
        if context.is_anonymous or context.user_id != request.target_id:
            raise HTTPException(status_code=403, detail="unauthorized transfer")

        # the source must be an anonymous session id, never another real account
        if not is_anonymous_id(request.source_id):
            raise HTTPException(
                status_code=403,
                detail="only anonymous sessions can be claimed",
            )

        projects = db.query(models.Project).filter(models.Project.user_id == request.source_id).all()
        count = len(projects)
        
        for project in projects:
            project.user_id = request.target_id
            
        db.commit()
        return ProjectTransferResponse(transferred_count=count, success=True)
    except Exception as e:
        db.rollback()
        raise to_http_error(e, "transfer")

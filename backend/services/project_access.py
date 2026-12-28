from fastapi import HTTPException
from sqlalchemy.orm import Session

from db import models


def get_owned_project(db: Session, project_id: str, user_id: str, not_found: str) -> models.Project:
    """raises a 404 with the `not_found` message when the project is missing or belongs to someone else"""
    project = db.query(models.Project).filter(
        models.Project.id == project_id,
        models.Project.user_id == user_id
    ).first()
    if not project:
        raise HTTPException(status_code=404, detail=not_found)
    return project

"""a per-project export hold, so at most one export dispatch generates notes at a time."""
import uuid
from datetime import timedelta
from typing import Optional

from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from db import models
from services.queue_service import DISPATCH_DEADLINE_SECONDS

# a crashed dispatch's hold lapses once the queue would have given up on it
HOLD_SECONDS = DISPATCH_DEADLINE_SECONDS

Project = models.Project


def _lapsed():
    return or_(Project.export_hold_until.is_(None), Project.export_hold_until < func.now())


def _set(db: Session, project_id: str, condition, token: Optional[str]) -> bool:
    until = func.now() + timedelta(seconds=HOLD_SECONDS) if token else None
    updated = (
        db.query(Project)
        .filter(Project.id == project_id, condition)
        .update({Project.export_hold_token: token, Project.export_hold_until: until}, synchronize_session=False)
    )
    db.commit()
    return updated > 0


def acquire(db: Session, project_id: str, token: Optional[str] = None) -> Optional[str]:
    """claims a free or lapsed hold, or one handed to `token`; returns the new token, or None when held"""
    # the token rotates on every claim and only the claimant knows the new one, so a duplicate
    # delivery of the same task still carries the old token and is turned away
    condition = _lapsed() if token is None else or_(_lapsed(), Project.export_hold_token == token)
    new_token = uuid.uuid4().hex
    return new_token if _set(db, project_id, condition, new_token) else None


def hand_off(db: Session, project_id: str, held: str, to: Optional[str] = None) -> Optional[str]:
    """passes the hold to the task that will present `to` (a fresh token by default); None if it was lost"""
    to = to or uuid.uuid4().hex
    return to if _set(db, project_id, Project.export_hold_token == held, to) else None


def release(db: Session, project_id: str, held: str) -> bool:
    return _set(db, project_id, Project.export_hold_token == held, None)

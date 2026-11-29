"""a per-project export hold, so at most one export dispatch generates notes at a time."""
import uuid
from datetime import timedelta
from typing import Optional

from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from db import models
from services.queue_service import DISPATCH_DEADLINE_SECONDS

# a chain whose dispatch died blocks a new trigger at most this long, by when the queue has given up on it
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


def _claim(token: str, attempt: int) -> str:
    return f"{token}.{attempt}"


def acquire(db: Session, project_id: str, token: Optional[str] = None, attempt: int = 0) -> Optional[str]:
    """a trigger (no `token`) claims a free or lapsed hold; a task claims one handed to `token`, or one an
    earlier attempt of itself left; returns the new token, or None when held"""
    # a claim is named for the delivery that made it: a duplicate of that delivery is turned away, while
    # the queue only raises the retry count after an attempt failed (crashed, cut off), so that one takes over
    if token is None:
        condition, new_token = _lapsed(), uuid.uuid4().hex
    else:
        # never a free hold: a late delivery after the chain released must not restart it unasked
        claimable = [token, *(_claim(token, earlier) for earlier in range(attempt))]
        condition, new_token = Project.export_hold_token.in_(claimable), _claim(token, attempt)
    return new_token if _set(db, project_id, condition, new_token) else None


def hand_off(db: Session, project_id: str, held: str, to: Optional[str] = None) -> Optional[str]:
    """passes the hold to the task that will present `to` (a fresh token by default); None if it was lost"""
    to = to or uuid.uuid4().hex
    return to if _set(db, project_id, Project.export_hold_token == held, to) else None


def release(db: Session, project_id: str, held: str) -> bool:
    return _set(db, project_id, Project.export_hold_token == held, None)

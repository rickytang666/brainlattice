"""a per-project export hold, so at most one export dispatch generates notes at a time."""

import contextvars
import logging
import threading
import time
import uuid
from datetime import timedelta
from typing import Optional

from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from db import models
from db.session import SessionLocal
from services.queue_service import DISPATCH_DEADLINE_SECONDS

logger = logging.getLogger(__name__)

# a chain whose dispatch died blocks a new trigger at most this long
HOLD_SECONDS = 120
# leaves room for a few failed renewals before a live dispatch loses its hold
RENEW_SECONDS = 30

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


def renew(db: Session, project_id: str, held: str) -> bool:
    return _set(db, project_id, Project.export_hold_token == held, held)


def start_renewing(project_id: str, held: str) -> threading.Event:
    """renews `held` in the background until the returned event is set or another dispatch has the hold"""
    stopped = threading.Event()
    # a thread, since vault assembly blocks the event loop; daemon, so it never outlives the process
    # copied so the thread's log entries carry the task's ids
    run = contextvars.copy_context().run
    threading.Thread(target=run, args=(_keep_renewing, project_id, held, stopped), daemon=True).start()
    return stopped


def _keep_renewing(project_id: str, held: str, stopped: threading.Event):
    # a hung dispatch must not hold its project forever, and the queue gives up on it at this point
    give_up_at = time.monotonic() + DISPATCH_DEADLINE_SECONDS
    while not stopped.wait(RENEW_SECONDS) and time.monotonic() < give_up_at:
        try:
            with SessionLocal() as db:
                if not renew(db, project_id, held):
                    return
        except Exception:
            # a warning, since the next renewal usually succeeds
            logger.warning(f"could not renew the export hold on project {project_id}", exc_info=True)

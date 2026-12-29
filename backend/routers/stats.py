import asyncio
import logging
from datetime import UTC, date, datetime, timedelta

import httpx
from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from db.session import SessionLocal

router = APIRouter()
logger = logging.getLogger(__name__)

COPIES_COUNTER = "cli_copies"
NPM_PACKAGE = "brainlattice"
NPM_FIRST_PUBLISHED = date(2026, 3, 5)
# npm caps one range query at 18 months, so the all-time total is summed over shorter chunks
NPM_RANGE_DAYS = 365


def npm_date_ranges(start: date, end: date) -> list[tuple[date, date]]:
    ranges = []
    while start <= end:
        chunk_end = min(start + timedelta(days=NPM_RANGE_DAYS - 1), end)
        ranges.append((start, chunk_end))
        start = chunk_end + timedelta(days=1)
    return ranges


async def fetch_npm_all_time_downloads(client: httpx.AsyncClient, today: date) -> int:
    async def fetch_range(start: date, end: date) -> int:
        resp = await client.get(
            f"https://api.npmjs.org/downloads/point/{start.isoformat()}:{end.isoformat()}/{NPM_PACKAGE}",
            timeout=5.0,
        )
        resp.raise_for_status()
        reply = resp.json()
        if isinstance(reply, dict) and isinstance(count := reply.get("downloads", 0), int):
            return count
        raise ValueError("unexpected npm reply")

    counts = await asyncio.gather(
        *(fetch_range(start, end) for start, end in npm_date_ranges(NPM_FIRST_PUBLISHED, today))
    )
    return sum(counts)


class DownloadStats(BaseModel):
    npm_downloads: int
    cli_copies: int
    total: int


@router.get("/downloads", response_model=DownloadStats)
async def get_download_stats():
    npm_count = 0
    try:
        async with httpx.AsyncClient() as client:
            npm_count = await fetch_npm_all_time_downloads(client, datetime.now(UTC).date())
    except (httpx.HTTPError, ValueError) as e:
        logger.error(f"failed to fetch npm stats: {e}")

    copies_count = 0
    db = SessionLocal()
    try:
        row = db.execute(
            text("SELECT value FROM counters WHERE name = :name"),
            {"name": COPIES_COUNTER},
        ).first()
        copies_count = row[0] if row else 0
    except SQLAlchemyError as e:
        logger.error(f"failed to fetch copies count: {e}")
    finally:
        db.close()

    return DownloadStats(npm_downloads=npm_count, cli_copies=copies_count, total=npm_count + copies_count)


@router.post("/copy")
async def track_cli_copy():
    db = SessionLocal()
    try:
        db.execute(
            text(
                "INSERT INTO counters (name, value) VALUES (:name, 1) "
                "ON CONFLICT (name) DO UPDATE SET value = counters.value + 1"
            ),
            {"name": COPIES_COUNTER},
        )
        db.commit()
        return {"status": "ok"}
    except SQLAlchemyError as e:
        db.rollback()
        logger.error(f"failed to increment copies count: {e}")
        return {"status": "error", "message": "counter unavailable"}
    finally:
        db.close()

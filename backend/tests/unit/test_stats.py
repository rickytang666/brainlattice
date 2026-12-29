import asyncio
import functools
import itertools
import re
import types
from datetime import date, timedelta

import httpx
import pytest
from sqlalchemy.exc import OperationalError

from routers import stats
from routers.stats import NPM_FIRST_PUBLISHED, fetch_npm_all_time_downloads, npm_date_ranges

RANGE_URL = re.compile(r"/downloads/point/(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})/brainlattice$")


def fake_npm(daily: dict[date, int], requested: list[tuple[date, date]]):
    def handler(request: httpx.Request) -> httpx.Response:
        match = RANGE_URL.search(request.url.path)
        assert match, f"unexpected npm url {request.url}"
        start, end = date.fromisoformat(match[1]), date.fromisoformat(match[2])
        assert (end - start).days < 540, "range over npm's 18 month cap"
        requested.append((start, end))
        total = sum(n for day, n in daily.items() if start <= day <= end)
        return httpx.Response(200, json={"downloads": total, "start": match[1], "end": match[2]})

    return handler


def all_time(daily: dict[date, int], today: date, requested: list | None = None) -> int:
    requested = requested if requested is not None else []

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake_npm(daily, requested))) as client:
            return await fetch_npm_all_time_downloads(client, today)

    return asyncio.run(run())


class TestNpmDateRanges:
    def test_ranges_cover_every_day_once(self):
        start, end = date(2026, 3, 5), date(2029, 1, 10)
        ranges = npm_date_ranges(start, end)
        assert ranges[0][0] == start
        assert ranges[-1][1] == end
        for (_, prev_end), (next_start, _) in itertools.pairwise(ranges):
            assert next_start == prev_end + timedelta(days=1)

    def test_single_day(self):
        day = date(2026, 3, 5)
        assert npm_date_ranges(day, day) == [(day, day)]


class TestAllTimeDownloads:
    def test_sums_downloads_since_first_publish(self):
        daily = {NPM_FIRST_PUBLISHED: 10, date(2026, 11, 1): 5, date(2027, 6, 1): 7, date(2028, 9, 1): 3}
        requested = []
        assert all_time(daily, date(2028, 12, 31), requested) == 25
        assert len(requested) == 3

    def test_total_never_decreases_as_downloads_age(self):
        daily = {NPM_FIRST_PUBLISHED + timedelta(days=i): 1 for i in range(0, 1200, 7)}
        totals = [all_time(daily, NPM_FIRST_PUBLISHED + timedelta(days=d)) for d in range(300, 900, 13)]
        assert totals == sorted(totals)
        assert totals[-1] > totals[0]

    def test_failed_range_raises_instead_of_undercounting(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(503)

        async def run():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                return await fetch_npm_all_time_downloads(client, date(2027, 6, 1))

        with pytest.raises(httpx.HTTPStatusError):
            asyncio.run(run())


class FakeSession:
    def __init__(self, error=None):
        self.error = error
        self.rolled_back = self.closed = False

    def execute(self, *args, **kwargs):
        if self.error:
            raise self.error
        return types.SimpleNamespace(first=lambda: (4,))

    def rollback(self):
        self.rolled_back = True

    def close(self):
        self.closed = True


def use_session(monkeypatch, error=None):
    session = FakeSession(error)
    monkeypatch.setattr(stats, "SessionLocal", lambda: session)
    return session


def use_npm(monkeypatch, reply):
    """answers every npm request with `reply`, or raises it"""

    def handler(request):
        if isinstance(reply, Exception):
            raise reply
        return reply

    client = functools.partial(httpx.AsyncClient, transport=httpx.MockTransport(handler))
    monkeypatch.setattr(stats.httpx, "AsyncClient", client)


def use_npm_count(monkeypatch, count):
    async def fake_fetch(client, today):
        return count

    monkeypatch.setattr(stats, "fetch_npm_all_time_downloads", fake_fetch)


def totals():
    result = asyncio.run(stats.get_download_stats())
    return result.npm_downloads, result.cli_copies, result.total


def database_down():
    return OperationalError("SELECT 1", {}, OSError("database is down"))


def test_endpoint_adds_copies_to_npm_total(monkeypatch):
    use_npm_count(monkeypatch, 191)
    use_session(monkeypatch)
    assert totals() == (191, 4, 195)


@pytest.mark.parametrize(
    "reply",
    [
        httpx.ConnectError("npm is down"),
        httpx.Response(503),
        httpx.Response(200, text="<html>"),
        httpx.Response(200, json=[]),
        httpx.Response(200, json={"downloads": None}),
    ],
    ids=["unreachable", "error status", "not json", "a list", "no count"],
)
def test_without_a_usable_npm_reply_only_the_copies_count(monkeypatch, reply):
    use_npm(monkeypatch, reply)
    use_session(monkeypatch)
    assert totals() == (0, 4, 4)


def test_without_the_database_only_npm_counts(monkeypatch):
    use_npm_count(monkeypatch, 191)
    session = use_session(monkeypatch, database_down())
    assert totals() == (191, 0, 191)
    assert session.closed


def test_a_copy_that_cannot_be_counted_is_reported_without_failing(monkeypatch):
    session = use_session(monkeypatch, database_down())
    assert asyncio.run(stats.track_cli_copy()) == {"status": "error", "message": "counter unavailable"}
    assert session.rolled_back and session.closed


def test_a_bug_in_the_npm_count_is_not_shown_as_zero(monkeypatch):
    async def broken(client, today):
        raise KeyError("bug")

    monkeypatch.setattr(stats, "fetch_npm_all_time_downloads", broken)
    with pytest.raises(KeyError):
        totals()


@pytest.mark.parametrize("route", [stats.get_download_stats, stats.track_cli_copy])
def test_a_bug_in_a_counter_query_is_not_shown_as_a_database_failure(monkeypatch, route):
    use_npm_count(monkeypatch, 191)
    session = use_session(monkeypatch, KeyError("bug"))
    with pytest.raises(KeyError):
        asyncio.run(route())
    assert session.closed

import asyncio
import itertools
import re
from datetime import date, timedelta

import httpx
import pytest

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


def test_endpoint_adds_copies_to_npm_total(monkeypatch):
    async def fake_fetch(client, today):
        return 191

    class FakeResult:
        def first(self):
            return (4,)

    class FakeSession:
        def execute(self, *args, **kwargs):
            return FakeResult()

        def close(self):
            pass

    monkeypatch.setattr(stats, "fetch_npm_all_time_downloads", fake_fetch)
    monkeypatch.setattr(stats, "SessionLocal", FakeSession)
    result = asyncio.run(stats.get_download_stats())
    assert (result.npm_downloads, result.cli_copies, result.total) == (191, 4, 195)

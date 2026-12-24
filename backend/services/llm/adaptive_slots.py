import asyncio
import heapq
import itertools
from contextlib import asynccontextmanager
from typing import List, Tuple


class AdaptiveSlots:
    """limits concurrent requests; the limit halves on a rate limit and grows back one slot at a time"""

    def __init__(self, max_size: int):
        self._max_size = max_size
        self.size = max_size
        # how often the size was cut; a caller passes the value it saw before its request to cut_since
        self.cuts = 0
        self._active = 0
        self._successes = 0
        self._waiting: List[Tuple[int, int, asyncio.Future]] = []
        self._arrivals = itertools.count()

    @asynccontextmanager
    async def slot(self, rejections: int = 0):
        """holds one slot; the caller with the most rejections so far goes first, then the earliest"""
        turn = asyncio.get_running_loop().create_future()
        heapq.heappush(self._waiting, (-rejections, next(self._arrivals), turn))
        self._admit()
        try:
            await turn
            yield
        finally:
            # a cancelled wait can still have been given its slot
            if turn.done() and not turn.cancelled():
                self._active -= 1
                self._admit()

    def _admit(self):
        while self._waiting and self._active < self.size:
            _, _, turn = heapq.heappop(self._waiting)
            if not turn.done():
                self._active += 1
                turn.set_result(None)

    def cut_since(self, cuts: int):
        """halves the slots in use, once per burst: a request sent before the latest cut says nothing about it"""
        if cuts != self.cuts:
            return
        self.cuts += 1
        self._successes = 0
        self.size = max(1, min(self.size, self._active) // 2)

    def record_success(self):
        """adds a slot after as many successes as there are slots"""
        if self.size >= self._max_size:
            return
        self._successes += 1
        if self._successes >= self.size:
            self._successes = 0
            self.size += 1
            self._admit()

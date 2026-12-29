"""A circuit breaker, like the one in a house.

When a service keeps failing, stop calling it for a few seconds. The caller gets
its answer at once instead of waiting, and the broken service gets room to recover.
"""
import time
from collections import deque


class Breaker:
    def __init__(self, rest=4.0, window=20, enough=8, clock=time.monotonic):
        self.rest, self.enough, self.clock = rest, enough, clock
        self.recent = deque(maxlen=window)  # True for each call that worked
        self.opened_at = None
        self.trying = False

    @property
    def open(self):
        return self.opened_at is not None

    def allows(self):
        """May this call go through? While open, one trial call is let in after a rest."""
        if not self.open:
            return True
        if self.trying or self.clock() - self.opened_at < self.rest:
            return False
        self.trying = True
        return True

    def worked(self):
        if self.open:
            self.reset()
        self.recent.append(True)

    def failed(self):
        self.recent.append(False)
        if self.trying:  # the trial failed: rest again
            self.opened_at, self.trying = self.clock(), False
        elif not self.open and len(self.recent) >= self.enough and self.recent.count(False) * 2 >= len(self.recent):
            self.opened_at = self.clock()

    def cancelled(self):
        """The call ended without an answer either way."""
        self.trying = False

    def reset(self):
        self.opened_at, self.trying = None, False
        self.recent.clear()

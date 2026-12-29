import pytest

from shop.breaker import Breaker


@pytest.fixture
def clock():
    class Clock:
        now = 0.0

        def __call__(self):
            return self.now

    return Clock()


def broken(clock):
    breaker = Breaker(rest=4, enough=8, clock=clock)
    for _ in range(8):
        assert breaker.allows()
        breaker.failed()
    return breaker


def test_opens_after_enough_failures(clock):
    assert broken(clock).open


def test_a_few_failures_are_normal(clock):
    breaker = Breaker(clock=clock)
    for i in range(100):
        breaker.failed() if i % 4 == 0 else breaker.worked()
    assert not breaker.open


def test_lets_one_trial_through_after_a_rest(clock):
    breaker = broken(clock)
    assert not breaker.allows()
    clock.now = 4.1
    assert breaker.allows()
    assert not breaker.allows()  # only one at a time


def test_closes_when_the_trial_works(clock):
    breaker = broken(clock)
    clock.now = 5
    breaker.allows()
    breaker.worked()
    assert not breaker.open and breaker.allows()


def test_rests_again_when_the_trial_fails(clock):
    breaker = broken(clock)
    clock.now = 5
    breaker.allows()
    breaker.failed()
    clock.now = 8
    assert not breaker.allows()
    clock.now = 9.1
    assert breaker.allows()


def test_a_cancelled_trial_does_not_block_the_next(clock):
    breaker = broken(clock)
    clock.now = 5
    breaker.allows()
    breaker.cancelled()
    assert breaker.allows()

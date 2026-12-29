import asyncio

import pytest

from shop.service import Service, Unavailable


def run(coroutine):
    return asyncio.run(coroutine)


async def fails():
    raise OSError("refused")


def test_a_slow_answer_is_cut_short():
    with pytest.raises(Unavailable):
        run(Service("test").guard("other", lambda: asyncio.sleep(5), timeout=0.05))


def test_retries_once_when_asked():
    tries = []

    async def second_time_lucky():
        tries.append(1)
        if len(tries) == 1:
            raise OSError
        return "answer"

    assert run(Service("test").guard("other", second_time_lucky, retry=True)) == "answer"


def test_does_not_retry_unless_it_is_safe():
    tries = []

    async def work():
        tries.append(1)
        raise OSError

    with pytest.raises(Unavailable):
        run(Service("test").guard("other", work))
    assert len(tries) == 1


def test_stops_calling_a_broken_service():
    calls = []

    async def work():
        calls.append(1)
        raise OSError

    async def many():
        service = Service("test")
        for _ in range(50):
            with pytest.raises(Unavailable):
                await service.guard("other", work)

    run(many())
    assert len(calls) == 8


def test_without_protections_it_keeps_calling():
    calls = []

    async def work():
        calls.append(1)
        raise OSError

    async def many():
        service = Service("test")
        service.protected = False
        for _ in range(50):
            with pytest.raises(Unavailable):
                await service.guard("other", work, retry=True)

    run(many())
    assert len(calls) == 50


def test_a_bug_is_not_mistaken_for_an_outage():
    async def bug():
        return 1 / 0

    with pytest.raises(ZeroDivisionError):
        run(Service("test").guard("other", bug))

import time

import pytest

from control.queries import QUERIES, picture
from control.room import Room


def rows(*items):
    return [{"metric": metric, "value": [0, str(value)]} for metric, value in items]


def answers(**some):
    return {name: some.get(name, []) for name in QUERIES}


def test_picture_adds_up_requests_and_failures():
    services = picture(answers(requests=rows(
        ({"service": "web", "result": "ok"}, 9), ({"service": "web", "result": "error"}, 2), ({"service": "web", "result": "shed"}, 1))))["services"]
    assert services["web"]["rate"] == 12 and services["web"]["bad"] == 3


def test_picture_tells_skipped_calls_from_failed_ones():
    link = picture(answers(
        calls=rows(({"service": "web", "to": "stock", "result": "skipped"}, 5), ({"service": "web", "to": "stock", "result": "timeout"}, 1)),
        open=rows(({"service": "web", "to": "stock"}, 1))))["links"]["web>stock"]
    assert link == {"rate": 6, "bad": 1, "skipped": 5, "open": True}


def test_picture_survives_an_empty_prometheus():
    empty = picture(answers(visit_p95=rows(({}, "NaN"))))
    assert empty["wait"] == 0 and empty["services"] == {} and empty["orders"]["paid"] == 0


def test_orders_become_wishes():
    room = Room()
    room.command({"do": "break", "service": "payment", "fault": "down"})
    room.command({"do": "protect", "on": False})
    assert room.wish("payment") == {"fault": "down", "protected": False, "rush": False}
    assert room.wish("web")["fault"] is None
    room.command({"do": "fix-all"})
    assert room.wish("payment")["fault"] is None


def test_crash_names_the_service():
    assert Room().command({"do": "crash", "service": "web"}) == "web"


@pytest.mark.parametrize("order", [
    {}, {"do": "break", "service": "control", "fault": "down"}, {"do": "break", "service": "web", "fault": "explode"},
    {"do": "break", "service": "database", "fault": "errors"}, {"do": "crash", "service": "database"}, {"do": "crash", "service": "../web"}])
def test_refuses_orders_it_does_not_know(order):
    with pytest.raises(ValueError):
        Room().command(order)


def test_a_fault_remembers_when_it_began():
    room = Room()
    room.command({"do": "break", "service": "redis", "fault": "slow"})
    assert abs(room.faults["redis"]["since"] - time.time()) < 1

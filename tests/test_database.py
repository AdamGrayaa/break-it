"""Tests with a real Postgres. They are skipped when none is running.

    docker run --rm -d -p 5544:5432 -e POSTGRES_USER=shop -e POSTGRES_PASSWORD=shop -e POSTGRES_DB=shop postgres:18-alpine
    TEST_DATABASE_URL=postgresql://shop:shop@localhost:5544/shop python -m pytest tests/test_database.py
"""
import asyncio
import importlib
import json
import os
import time
import uuid

import pytest

from shop.service import Service, Unavailable
from shop.stores import Database

ADDRESS = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not ADDRESS, reason="TEST_DATABASE_URL is not set")


async def slow_road(delay):
    """A proxy that delivers everything late, like Toxiproxy does."""
    host, port = ADDRESS.split("@")[1].split("/")[0].split(":")

    async def carry(reader, writer):
        try:
            while data := await reader.read(65536):
                await asyncio.sleep(delay[0])
                writer.write(data)
                await writer.drain()
        except OSError:
            pass
        finally:
            writer.close()

    async def visit(reader, writer):
        there = await asyncio.open_connection(host, int(port))
        await asyncio.gather(carry(reader, there[1]), carry(there[0], writer))

    server = await asyncio.start_server(visit, "127.0.0.1", 0)
    return server.sockets[0].getsockname()[1]


async def connected(monkeypatch, name="test"):
    monkeypatch.setenv("DATABASE_URL", ADDRESS)
    database = Database(Service(name))
    await database.open()
    return database


def test_the_timeout_holds_when_the_database_is_slow(monkeypatch):
    async def main():
        delay = [0.0]
        port = await slow_road(delay)
        monkeypatch.setenv("DATABASE_URL", ADDRESS.split("@")[0] + f"@127.0.0.1:{port}/shop")
        database = Database(Service("test"))
        await database.open()
        await database.run(lambda db: db.fetchval("SELECT 1"))
        delay[0] = 6
        began = time.monotonic()
        with pytest.raises(Unavailable):
            await database.run(lambda db: db.fetchval("SELECT 1"), timeout=0.5)
        assert time.monotonic() - began < 2
        delay[0] = 0
        await asyncio.sleep(0.2)
        assert await database.run(lambda db: db.fetchval("SELECT 1"), timeout=3) == 1
        database.pool.terminate()

    asyncio.run(main())


class Request:
    def __init__(self, body):
        self.body = body

    async def json(self):
        return self.body


def test_a_failed_order_can_be_tried_again_and_its_stock_comes_back(monkeypatch):
    async def main():
        orders, stock = importlib.import_module("shop.orders"), importlib.import_module("shop.stock")
        for module in (orders, stock):
            module.service.protected = False
            monkeypatch.setenv("DATABASE_URL", ADDRESS)
            await module.database.open()
        bank_works = [False]

        async def call(to, method, path, body=None, **_):
            if to == "stock":
                answer = await stock.reserve(Request(body))
                return answer.status, json.loads(answer.text)
            if not bank_works[0]:
                raise Unavailable("payment")
            return 201, {}

        monkeypatch.setattr(orders.service, "call", call)
        db, number = orders.database.pool, uuid.uuid4().hex
        await db.execute("UPDATE stock SET left_over = 300 WHERE sku = 'grund'")
        left = lambda: db.fetchval("SELECT left_over FROM stock WHERE sku = 'grund'")
        order = Request({"order": number, "items": {"grund": 2}})

        with pytest.raises(Unavailable):
            await orders.place(order)
        assert await db.fetchval("SELECT status FROM orders WHERE id = $1", number) == "failed"
        assert await left() == 298

        await db.execute("UPDATE reservations SET created = now() - interval '3 minutes' WHERE order_id = $1", number)
        await stock.put_back()
        assert await left() == 300

        bank_works[0] = True
        assert (await orders.place(order)).status == 201
        assert tuple(await db.fetchrow("SELECT status, queued FROM orders WHERE id = $1", number)) == ("paid", False)
        assert await left() == 298
        await stock.put_back()
        assert await left() == 298
        for module in (orders, stock):
            module.database.pool.terminate()

    asyncio.run(main())


def test_two_copies_never_take_the_same_waiting_order(monkeypatch):
    async def main():
        orders = importlib.import_module("shop.orders")
        monkeypatch.setenv("DATABASE_URL", ADDRESS)
        orders.service.protected = True
        await orders.database.open()
        db, charged = orders.database.pool, []
        await db.execute("DELETE FROM orders")
        for i in range(30):
            await db.execute("INSERT INTO orders (id, items, cents, status, tried) VALUES ($1, '{}', 100, 'waiting', now() - interval '1 minute')", f"wait-{i}")

        async def charge(order, cents):
            charged.append(order)
            await asyncio.sleep(0.001)

        monkeypatch.setattr(orders, "charge", charge)
        await asyncio.gather(orders.settle(), orders.settle())
        assert len(charged) == len(set(charged)) == 30
        db.terminate()

    asyncio.run(main())

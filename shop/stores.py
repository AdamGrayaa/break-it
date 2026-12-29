"""Connections to the database (Postgres) and the queue and baskets (Redis).

Both go through Toxiproxy, a small proxy that can slow or cut a connection on
purpose. That is how the control room breaks a database without harming its data.
"""
import asyncio
import os

import asyncpg
import redis.asyncio as redis

from shop.service import PATIENCE

TABLES = """
CREATE TABLE IF NOT EXISTS products (sku text PRIMARY KEY, name text NOT NULL, colour text NOT NULL, cents int NOT NULL);
CREATE TABLE IF NOT EXISTS stock (sku text PRIMARY KEY, left_over int NOT NULL CHECK (left_over >= 0));
CREATE TABLE IF NOT EXISTS reservations (order_id text PRIMARY KEY, items jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS orders (
    id text PRIMARY KEY, items jsonb NOT NULL, cents int NOT NULL, status text NOT NULL,
    queued boolean NOT NULL DEFAULT false,
    created timestamptz NOT NULL DEFAULT now(), tried timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS orders_open ON orders (created) WHERE status = 'waiting' OR NOT queued;
CREATE TABLE IF NOT EXISTS charges (order_id text PRIMARY KEY, cents int NOT NULL, created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS mails (order_id text PRIMARY KEY, sent timestamptz NOT NULL DEFAULT now());
"""

PRODUCTS = [
    ("belair", "Belair", "#c8452f", 3900), ("grund", "Grund", "#1f5c57", 4500),
    ("kirchberg", "Kirchberg", "#e0a526", 5200), ("pfaffenthal", "Pfaffenthal", "#3c4f9c", 3400),
    ("clausen", "Clausen", "#8c3b5e", 4100), ("limpertsberg", "Limpertsberg", "#5f8a4a", 4800),
]


class Database:
    def __init__(self, service):
        self.service, self.pool = service, None

    async def open(self):
        address = os.environ.get("DATABASE_URL", "postgresql://shop:shop@toxiproxy:5432/shop")
        while True:  # the database may start later than we do
            try:
                self.pool = await asyncpg.create_pool(address, min_size=0, max_size=10, timeout=3)
                async with self.pool.acquire() as connection, connection.transaction():
                    await connection.execute("SELECT pg_advisory_xact_lock(1)")  # one copy at a time
                    await connection.execute(TABLES)
                    await connection.executemany("INSERT INTO products VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", PRODUCTS)
                    await connection.executemany("INSERT INTO stock VALUES ($1, 500) ON CONFLICT DO NOTHING", [p[:1] for p in PRODUCTS])
                return
            except (OSError, TimeoutError, asyncpg.PostgresError, asyncpg.InterfaceError) as problem:
                self.service.log.warning("waiting for the database: %r", problem)
                if self.pool:
                    self.pool.terminate()
                await asyncio.sleep(1)

    async def run(self, work, timeout=1.0, retry=False):
        """Run work(connection) as one transaction: all of it happens, or none of it."""

        limit = timeout if self.service.protected else PATIENCE

        async def attempt():
            async with self.pool.acquire() as connection:
                # Cancelling politely means waiting for the database to agree, and a slow database
                # is slow at that too. So when time is up, drop the connection. Postgres then
                # undoes the unfinished transaction by itself.
                axe = asyncio.get_running_loop().call_later(limit, connection.terminate)
                try:
                    async with connection.transaction():
                        return await work(connection)
                finally:
                    axe.cancel()

        return await self.service.guard("database", attempt, timeout, retry)


def open_redis():
    return redis.from_url(
        os.environ.get("REDIS_URL", "redis://toxiproxy:6379"),
        decode_responses=True, socket_connect_timeout=2, retry=None, max_connections=100,
    )

"""Mail: reads the queue and sends a confirmation for each order. Pretend mails only.

Nobody waits for this service. When it stops, mails pile up in the queue and go out
later. A mail taken by a copy that crashed is picked up by another after 5 seconds.
"""
import asyncio
import random

import redis.asyncio as redis
from prometheus_client import Counter

from shop.service import SECONDS, REQUESTS, Service
from shop.stores import Database, open_redis

service = Service("mail")
database = Database(service)
queue = None
SENT = Counter("shop_mails_total", "Confirmation mails sent")


async def setup():
    global queue
    queue = open_redis()
    await database.open()


async def join():
    try:
        await queue.xgroup_create("mail", "senders", id="0", mkstream=True)
    except redis.ResponseError as problem:
        if "BUSYGROUP" not in str(problem):
            raise


async def work():
    if service.fault == "down":
        return
    await service.guard("redis", join)
    _, left_behind, *_ = await service.guard("redis", lambda: queue.xautoclaim("mail", "senders", service.copy, 5000, count=20))
    fresh = await service.guard("redis", lambda: queue.xreadgroup("senders", service.copy, {"mail": ">"}, count=20))
    letters = [letter for letter in left_behind if letter[1]] + (fresh[0][1] if fresh else [])
    for number, letter in letters:
        if service.fault == "slow":
            await asyncio.sleep(1)
        if service.fault == "errors" and random.random() < 0.5:
            REQUESTS.labels("mail", "error").inc()
            continue  # not ticked off, so it comes back
        with SECONDS.labels("mail").time():
            await asyncio.sleep(0.01)
            new = await database.run(lambda db: db.fetchval(
                "INSERT INTO mails (order_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1", letter["order"]))
        await service.guard("redis", lambda: queue.xack("mail", "senders", number))
        REQUESTS.labels("mail", "ok").inc()
        if new:
            SENT.inc()


service.every(0.3, work)

if __name__ == "__main__":
    service.run(setup)

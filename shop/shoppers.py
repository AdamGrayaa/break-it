"""Shoppers: pretend customers who browse, fill baskets and check out, all day long.

They arrive at a steady pace whether or not the shop keeps up, like real people do.
What they see is the only number that matters in the end.
"""
import asyncio
import os
import random
import time
import uuid

import aiohttp
from prometheus_client import Counter, Histogram

from shop.service import LATE, Service

RATE = float(os.environ.get("SHOPPERS_PER_SECOND", 24))
RUSH = 8  # rush hour brings this many times more
GIVE_UP = 5.0  # seconds before a shopper leaves
KINDS = {"browse": 0.6, "basket": 0.25, "checkout": 0.15}
SKUS = ["belair", "grund", "kirchberg", "pfaffenthal", "clausen", "limpertsberg"]
# Every shopper is somebody new, so every visit is a new connection. That spreads them over all copies.
NEW = {"Connection": "close"}
SHOP = os.environ.get("SHOP_URL", "http://web:8080")

service = Service("shoppers")
VISITS = Counter("shop_visits_total", "What shoppers got", ["kind", "result"])
WAIT = Histogram("shop_visit_seconds", "How long shoppers waited", ["kind"], buckets=LATE)
for kind in KINDS:
    for result in ("ok", "stand_in", "failed"):
        VISITS.labels(kind, result)


async def visit(kind):
    who, began, result = uuid.uuid4().hex, time.perf_counter(), "failed"
    if kind == "browse":
        ask = service.http.get(f"{SHOP}/api/products", headers=NEW)
    elif kind == "basket":
        ask = service.http.post(f"{SHOP}/api/baskets/{who}", json={"sku": random.choice(SKUS)}, headers=NEW)
    else:
        ask = service.http.post(f"{SHOP}/api/checkout/{who}", json={"order": who, "items": {random.choice(SKUS): 1}}, headers=NEW)
    try:
        async with asyncio.timeout(GIVE_UP), ask as response:
            await response.read()
            if response.status < 400:
                result = "stand_in" if "X-Stand-In" in response.headers else "ok"
    except (TimeoutError, OSError, aiohttp.ClientError):
        pass
    VISITS.labels(kind, result).inc()
    WAIT.labels(kind).observe(time.perf_counter() - began)


async def arrive():
    crowd = set()
    while True:
        task = asyncio.create_task(visit(random.choices(list(KINDS), KINDS.values())[0]))
        crowd.add(task)
        task.add_done_callback(crowd.discard)
        await asyncio.sleep(random.expovariate(RATE * (RUSH if service.rush else 1)))


service.jobs.append(arrive)

if __name__ == "__main__":
    service.run()

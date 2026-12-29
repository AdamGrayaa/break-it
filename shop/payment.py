"""Payment: a pretend bank. No real money, no real cards."""
import asyncio
import random

from aiohttp import web
from prometheus_client import Counter

from shop.service import Service
from shop.stores import Database

service = Service("payment")
database = Database(service)
REPEATS = Counter("shop_repeat_charges_blocked_total", "Second charges for the same order that were refused")


async def charge(request):
    """The order number is the key. Asking twice for one order takes the money once."""
    body = await request.json()
    await asyncio.sleep(random.uniform(0.04, 0.09))  # the bank thinks
    new = await database.run(lambda db: db.fetchval(
        "INSERT INTO charges (order_id, cents) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1", body["order"], body["cents"]))
    if not new:
        REPEATS.inc()
    return web.json_response({"charged": body["order"], "repeat": not new}, status=201)


service.app.add_routes([web.post("/charges", charge)])

if __name__ == "__main__":
    service.run(database.open)

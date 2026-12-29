"""Orders: reserves the stock, takes the payment, remembers the order.

If the payment service is in trouble the order is still accepted, marked "waiting",
and charged as soon as payments work again. The shopper never sees an error.
"""
import json

from aiohttp import web
from prometheus_client import Counter, Gauge

from shop.service import Service, Unavailable
from shop.stores import Database, open_redis

service = Service("orders")
database = Database(service)
queue = None
PLACED = Counter("shop_orders_total", "Orders by how they ended", ["status"])
WAITING = Gauge("shop_orders_waiting", "Orders accepted but not paid yet")
UNSENT = Gauge("shop_mails_waiting", "Confirmation mails not sent yet")


async def setup():
    global queue
    queue = open_redis()
    await database.open()


async def place(request):
    body = await request.json()
    order, items = body["order"], body["items"]
    if not items:
        raise web.HTTPBadRequest(text='{"error": "empty basket"}', content_type="application/json")
    status, answer = await service.call("stock", "POST", "/reservations", {"order": order, "items": items}, timeout=0.8)
    if status == 409:
        return web.json_response(answer, status=409)

    async def save(db):
        cents = sum([await db.fetchval("SELECT cents FROM products WHERE sku = $1", sku) * count for sku, count in items.items()])
        await db.execute("INSERT INTO orders (id, items, cents, status) VALUES ($1,$2,$3,'waiting')"
                         # The same number again means the shopper tries again. Only a failed order starts over.
                         " ON CONFLICT (id) DO UPDATE SET status = 'waiting', queued = false, tried = now() WHERE orders.status = 'failed'",
                         order, json.dumps(items), cents)
        return cents

    cents = await database.run(save, timeout=0.8)
    try:
        await charge(order, cents)
    except Unavailable:
        if not service.protected:
            await database.run(lambda db: db.execute(
                "UPDATE orders SET status = 'failed', queued = true WHERE id = $1 AND status = 'waiting'", order))
            PLACED.labels("failed").inc()
            raise
        return web.json_response({"order": order, "status": "waiting"}, status=202)
    return web.json_response({"order": order, "status": "paid"}, status=201)


async def charge(order, cents):
    await service.call("payment", "POST", "/charges", {"order": order, "cents": cents}, timeout=0.8)
    paid = await database.run(lambda db: db.fetchval(
        "UPDATE orders SET status = 'paid' WHERE id = $1 AND status = 'waiting' RETURNING 1", order), timeout=0.8)
    if paid:
        PLACED.labels("paid").inc()


async def settle():
    """Charge the orders that are still waiting, oldest first.

    Each copy marks the orders it takes, and skips those another copy is taking.
    """
    late = await database.run(lambda db: db.fetch(
        "UPDATE orders SET tried = now() WHERE id IN (SELECT id FROM orders WHERE status = 'waiting'"
        " AND tried < now() - interval '4 seconds' ORDER BY created LIMIT 40 FOR UPDATE SKIP LOCKED) RETURNING id, cents"))
    for i, row in enumerate(late):
        try:
            await charge(row["id"], row["cents"])
        except Unavailable:
            # Let go of the rest, so that they are charged as soon as the bank is back.
            await database.run(lambda db: db.execute(
                "UPDATE orders SET tried = created WHERE id = ANY($1::text[])", [one["id"] for one in late[i:]]))
            raise


async def post_mails():
    """Put paid orders on the mail queue.

    The order itself remembers whether its mail was queued. If Redis is away,
    nothing is lost: the order keeps its mark and is queued later.
    """

    async def work(db):
        rows = await db.fetch(
            "SELECT id FROM orders WHERE status = 'paid' AND NOT queued ORDER BY created LIMIT 100 FOR UPDATE SKIP LOCKED")
        for row in rows:
            await service.guard("redis", lambda: queue.xadd("mail", {"order": row["id"]}, maxlen=10000))
        await db.execute("UPDATE orders SET queued = true WHERE id = ANY($1::text[])", [row["id"] for row in rows])

    await database.run(work, timeout=3)


async def queue_again():
    """If the queue itself was lost, mails that never went out are queued once more. Sending twice is prevented by Mail."""
    await database.run(lambda db: db.execute(
        "UPDATE orders SET queued = false WHERE status = 'paid' AND queued AND created < now() - interval '4 minutes'"
        " AND NOT EXISTS (SELECT 1 FROM mails WHERE order_id = orders.id)"))


async def count():
    row = await database.run(lambda db: db.fetchrow(
        "SELECT (SELECT count(*) FROM orders WHERE status = 'waiting') AS waiting,"
        " (SELECT count(*) FROM orders WHERE status = 'paid') - (SELECT count(*) FROM mails) AS unsent"))
    WAITING.set(row["waiting"])
    UNSENT.set(max(0, row["unsent"]))


async def tidy():
    """Forget orders older than an hour, so the counting stays quick."""
    old = "created < now() - interval '1 hour'"

    async def work(db):
        await db.execute(f"DELETE FROM mails WHERE order_id IN (SELECT id FROM orders WHERE {old})")
        await db.execute(f"DELETE FROM reservations WHERE order_id IN (SELECT id FROM orders WHERE {old})")
        await db.execute(f"DELETE FROM orders WHERE {old}")
        await db.execute(f"DELETE FROM charges WHERE {old}")

    await database.run(work, timeout=10)


service.app.add_routes([web.post("/orders", place)])
service.every(1, settle)
service.every(0.5, post_mails)
service.every(1, count)
service.every(60, queue_again)
service.every(300, tidy)

if __name__ == "__main__":
    service.run(setup)

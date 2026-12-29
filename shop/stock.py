"""Stock: how many of each umbrella are left, and who has reserved them."""
import json

from aiohttp import web

from shop.service import Service
from shop.stores import Database

service = Service("stock")
database = Database(service)


async def levels(_):
    rows = await database.run(lambda db: db.fetch("SELECT sku, left_over FROM stock"), retry=True)
    return web.json_response({row["sku"]: row["left_over"] for row in rows})


async def reserve(request):
    """Reserving twice for the same order counts once, so callers may safely try again."""
    body = await request.json()
    order, items = body["order"], body["items"]

    async def work(db):
        new = await db.fetchval(
            "INSERT INTO reservations (order_id, items) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1", order, json.dumps(items))
        if not new:
            return True
        for sku, count in sorted(items.items()):  # always in the same order, so two orders never block each other
            # A delivery arrives when the shelf is nearly empty.
            left = await db.fetchval(
                "UPDATE stock SET left_over = left_over - $2 + CASE WHEN left_over < 60 THEN 500 ELSE 0 END"
                " WHERE sku = $1 AND left_over >= $2 RETURNING left_over", sku, count)
            if left is None:
                raise web.HTTPConflict(text=json.dumps({"error": f"not enough {sku}"}), content_type="application/json")
        return True

    await database.run(work, retry=True)
    return web.json_response({"reserved": order}, status=201)


async def put_back():
    """Umbrellas that were reserved for an order that failed, or never came, return to the shelf."""
    await database.run(lambda db: db.execute("""
        WITH freed AS (
            DELETE FROM reservations r WHERE r.created < now() - interval '2 minutes'
            AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = r.order_id AND o.status <> 'failed') RETURNING items
        ), back AS (SELECT key AS sku, sum(value::int) AS count FROM freed, jsonb_each_text(items) GROUP BY key)
        UPDATE stock SET left_over = left_over + back.count FROM back WHERE stock.sku = back.sku"""), timeout=3)


service.every(20, put_back)
service.app.add_routes([web.get("/levels", levels), web.post("/reservations", reserve)])

if __name__ == "__main__":
    service.run(database.open)

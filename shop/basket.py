"""Basket: what each visitor has picked. Kept in Redis and forgotten after an hour."""
from aiohttp import web

from shop.service import Service
from shop.stores import open_redis

service = Service("basket")
store = None


async def setup():
    global store
    store = open_redis()


async def look(request):
    items = await service.guard("redis", lambda: store.hgetall(f"basket:{request.match_info['visitor']}"), retry=True)
    return web.json_response({sku: int(count) for sku, count in items.items()})


async def add(request):
    key, sku = f"basket:{request.match_info['visitor']}", (await request.json())["sku"]

    async def work():
        async with store.pipeline(transaction=True) as steps:
            return await steps.hincrby(key, sku, 1).expire(key, 3600).execute()

    await service.guard("redis", work)
    return web.json_response({"added": sku}, status=201)


async def empty(request):
    await service.guard("redis", lambda: store.delete(f"basket:{request.match_info['visitor']}"), retry=True)
    return web.json_response({})


service.app.add_routes([
    web.get("/baskets/{visitor}", look), web.post("/baskets/{visitor}", add), web.delete("/baskets/{visitor}", empty),
])

if __name__ == "__main__":
    service.run(setup)

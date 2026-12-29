"""Catalog: what the shop sells."""
from aiohttp import web

from shop.service import Service
from shop.stores import Database

service = Service("catalog")
database = Database(service)


async def products(_):
    rows = await database.run(lambda db: db.fetch("SELECT sku, name, colour, cents FROM products ORDER BY name"), retry=True)
    return web.json_response([dict(row) for row in rows])


service.app.add_routes([web.get("/products", products)])

if __name__ == "__main__":
    service.run(database.open)

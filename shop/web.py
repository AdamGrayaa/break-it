"""Web: the only service shoppers talk to. It asks the others and always tries to show something."""
import hashlib
import re
from pathlib import Path

from aiohttp import web

from shop.service import Service, Unavailable

service = Service("web")
PAGE = (Path(__file__).parent / "shop.html").read_text()
last_products = None  # the stand-in when the catalog does not answer


def render():
    """Stands in for building a page: a few milliseconds of real work for the processor."""
    hashlib.pbkdf2_hmac("sha256", b"umbrella", b"rain", 30000)


def visitor(request):
    name = request.match_info["visitor"]
    if not re.fullmatch(r"[\w-]{1,64}", name):
        raise web.HTTPBadRequest
    return name


def answer(body, stand_in, status=200):
    """`stand_in` says that something was missing and what we did instead."""
    return web.json_response(body | {"stand_in": stand_in}, status=status, headers={"X-Stand-In": "1"} if stand_in else {})


async def home(_):
    return web.Response(text=PAGE, content_type="text/html")


async def products(_):
    global last_products
    render()
    stand_in = None
    try:
        _, last_products = await service.call("catalog", "GET", "/products", retry=True)
    except Unavailable:
        if not service.protected or last_products is None:
            raise
        stand_in = "Showing the last product list we saw."
    levels = None
    try:
        _, levels = await service.call("stock", "GET", "/levels", timeout=0.5)
    except Unavailable:
        if not service.protected:
            raise
        stand_in = stand_in or "We can't check the stock right now."
    return answer({"products": last_products, "levels": levels}, stand_in)


async def look(request):
    """The basket from last time, for a shopper who comes back."""
    try:
        _, items = await service.call("basket", "GET", f"/baskets/{visitor(request)}", timeout=0.5, retry=True)
    except Unavailable:
        if not service.protected:
            raise
        return answer({"items": {}}, "We can't open your basket right now.")
    return answer({"items": items}, None)


async def add(request):
    render()
    body = {"sku": str((await request.json())["sku"])[:40]}
    try:
        await service.call("basket", "POST", f"/baskets/{visitor(request)}", body)
    except Unavailable:
        if not service.protected:
            raise
        return answer({"added": body["sku"]}, "Your basket is kept on your device for now.", 201)
    return answer({"added": body["sku"]}, None, 201)


async def checkout(request):
    render()
    who, body, stand_in = visitor(request), await request.json(), None
    order = str(body["order"])
    if not re.fullmatch(r"[\w-]{8,64}", order):
        raise web.HTTPBadRequest
    items = {str(sku)[:40]: max(1, min(9, int(count))) for sku, count in list(body["items"].items())[:20]}
    status, result = await service.call("orders", "POST", "/orders", {"order": order, "items": items}, timeout=2.8)
    if status >= 400:
        return web.json_response(result, status=status)
    if result["status"] == "waiting":
        stand_in = "Your order is safe. We will take the payment in a moment."
    try:
        await service.call("basket", "DELETE", f"/baskets/{who}", timeout=0.3)
    except Unavailable:
        pass  # an old basket is not worth an error after a good order
    return answer(result, stand_in, status)


service.app.add_routes([
    web.get("/", home), web.get("/api/products", products),
    web.get("/api/baskets/{visitor}", look), web.post("/api/baskets/{visitor}", add), web.post("/api/checkout/{visitor}", checkout),
])

if __name__ == "__main__":
    service.run()

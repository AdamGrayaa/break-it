"""The control room: breaks things on purpose, asks Prometheus what happened, and shows it live.

It works like Kubernetes itself. It keeps a list of how things should be ("payment is
down, protections are on") and repeats it to every copy each second. A copy that has just
started learns the current wishes within a second, and nothing is forgotten.
"""
import asyncio
import json
import logging
import os
import socket
import time
from pathlib import Path

import aiohttp
from aiohttp import web

from control.queries import QUERIES, picture

SERVICES = ("web", "catalog", "basket", "stock", "orders", "payment", "mail")
STORES = ("database", "redis")
FAULTS = ("down", "slow", "errors")
FIX_AFTER = 180  # seconds until a forgotten fault is taken away again
PROMETHEUS = os.environ.get("PROMETHEUS_URL", "http://prometheus:9090")
TOXIPROXY = os.environ.get("TOXIPROXY_URL", "http://toxiproxy:8474")
PLATFORM = os.environ.get("PLATFORM", "Docker")
HERE = Path(__file__).parent / "web"
log = logging.getLogger("control")


class Room:
    def __init__(self):
        self.faults = {}  # {"payment": {"kind": "down", "since": 1700000000}}
        self.protected, self.rush = True, False
        self.seen = {}  # copies: {("web", "web-1"): {"up": True, "age": 3, "last": ...}}
        self.screens = set()
        self.frame = None
        self.http = None

    # What the operator asks for

    def command(self, order):
        """Carry out one order from the screen. Returns the service to crash, if any."""
        what, target = order.get("do"), order.get("service")
        if what == "break" and order.get("fault") in FAULTS and target in SERVICES + STORES:
            if target in STORES and order["fault"] == "errors":
                raise ValueError("a store can be cut off or slow, not half wrong")
            self.faults[target] = {"kind": order["fault"], "since": time.time()}
        elif what == "fix" and target in SERVICES + STORES:
            self.faults.pop(target, None)
        elif what == "fix-all":
            self.faults.clear()
            self.rush = False
        elif what == "rush":
            self.rush = bool(order.get("on"))
        elif what == "protect":
            self.protected = bool(order.get("on"))
        elif what == "crash" and target in SERVICES:
            return target
        else:
            raise ValueError("unknown order")

    def wish(self, service):
        return {"fault": self.faults.get(service, {}).get("kind"), "protected": self.protected, "rush": self.rush}

    # Making it so

    async def copies(self, service):
        """The addresses of every running copy, from the network's own phone book (DNS)."""
        try:
            found = await asyncio.get_running_loop().getaddrinfo(f"{service}-copies", 9000, type=socket.SOCK_STREAM, family=socket.AF_INET)
        except OSError:
            return []
        return sorted({address[4][0] for address in found})

    async def tell(self, service, address, path="/wish"):
        async with self.http.post(f"http://{address}:9000{path}", json=self.wish(service), timeout=aiohttp.ClientTimeout(total=0.8)) as answer:
            return await answer.json(content_type=None)

    async def reach(self, service):
        now = time.time()
        addresses = await self.copies(service)
        answers = await asyncio.gather(*(self.tell(service, address) for address in addresses), return_exceptions=True)
        for address, answer in zip(addresses, answers):
            if isinstance(answer, dict):
                # A copy that restarted may come back under a new address with the same name.
                self.seen[service, answer["copy"]] = {"up": True, "age": answer["age"], "last": now, "address": address}
        for (name, copy), entry in list(self.seen.items()):
            if name == service and entry["last"] != now:
                entry["up"] = False
                replaced = sum(e["up"] for (n, _), e in self.seen.items() if n == name)
                if now - entry["last"] > (3 if replaced > 1 else 40):
                    del self.seen[name, copy]

    async def set_store(self, store):
        kind = self.faults.get(store, {}).get("kind")
        url = f"{TOXIPROXY}/proxies/{store}"
        async with self.http.get(url) as answer:
            proxy = await answer.json()
        if proxy["enabled"] != (kind != "down"):
            await self.http.post(url, json={"enabled": kind != "down"})
        slow = any(toxic["name"] == "slow" for toxic in proxy["toxics"])
        if kind == "slow" and not slow:
            await self.http.post(f"{url}/toxics", json={"name": "slow", "type": "latency", "attributes": {"latency": 8000}})
        elif kind != "slow" and slow:
            await self.http.delete(f"{url}/toxics/slow")

    async def crash(self, service):
        """Crash one copy, for real. Whoever runs the copies has to bring it back."""
        for address in await self.copies(service):
            try:
                return await self.tell(service, address, "/crash")
            except (OSError, TimeoutError, aiohttp.ClientError):
                continue
        raise ValueError(f"no copy of {service} is running")

    # Looking

    async def ask(self, query):
        async with self.http.get(f"{PROMETHEUS}/api/v1/query", params={"query": query}) as answer:
            return (await answer.json())["data"]["result"]

    async def alarms(self):
        async with self.http.get(f"{PROMETHEUS}/api/v1/alerts") as answer:
            return sorted({alert["labels"]["alertname"] for alert in (await answer.json())["data"]["alerts"] if alert["state"] == "firing"})

    async def look(self):
        *answers, alarms = await asyncio.gather(*(self.ask(query) for query in QUERIES.values()), self.alarms())
        frame = picture(dict(zip(QUERIES, answers)))
        for name in SERVICES:
            copies = [{"id": copy[-5:], "up": entry["up"], "age": entry["age"]}
                      for (service, copy), entry in sorted(self.seen.items()) if service == name]
            frame["services"].setdefault(name, {"rate": 0, "bad": 0, "p95": 0})["copies"] = copies
        return frame | {
            "time": time.time(), "mode": "live", "platform": PLATFORM, "alarms": alarms,
            "faults": self.faults, "protected": self.protected, "rush": self.rush, "fix_after": FIX_AFTER,
        }

    async def tick(self):
        for target, fault in list(self.faults.items()):
            if time.time() - fault["since"] > FIX_AFTER:
                log.warning("%s has been %s for too long, fixing it", target, fault["kind"])
                self.faults.pop(target, None)
        await asyncio.gather(*(self.reach(service) for service in SERVICES + ("shoppers",)))
        await asyncio.gather(*(self.set_store(store) for store in STORES))
        self.frame = json.dumps(await self.look())
        for screen in self.screens:
            screen.set()

    async def run(self):
        while True:
            began = time.monotonic()
            try:
                async with asyncio.timeout(4):
                    await self.tick()
            except (OSError, TimeoutError, KeyError, aiohttp.ClientError) as problem:
                log.warning("missed a beat: %r", problem)
            await asyncio.sleep(max(0.05, 1 - (time.monotonic() - began)))


room = Room()


async def stream(request):
    """Send every new frame to the browser over one open connection."""
    response = web.StreamResponse(headers={"Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no"})
    await response.prepare(request)
    fresh = asyncio.Event()
    fresh.set()
    room.screens.add(fresh)
    try:
        while True:
            await fresh.wait()
            fresh.clear()
            if room.frame:
                await response.write(f"data: {room.frame}\n\n".encode())
    except ConnectionResetError:
        pass
    finally:
        room.screens.discard(fresh)
    return response


async def command(request):
    # Browsers only send JSON across sites after asking permission, which we never give.
    # So another website cannot press these buttons behind your back.
    if request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType
    try:
        target = room.command(await request.json())
        if target:
            await room.crash(target)
    except (ValueError, TypeError, AttributeError) as problem:
        return web.json_response({"error": str(problem)}, status=400)
    return web.json_response({"done": True})


async def start(app):
    room.http = aiohttp.ClientSession(connector=aiohttp.TCPConnector(ttl_dns_cache=1), timeout=aiohttp.ClientTimeout(total=3))
    app["beat"] = asyncio.create_task(room.run())


async def health(_):
    return web.Response(text="ok")


async def index(_):
    page = (HERE / "index.html").read_text().replace('data-mode="demo"', 'data-mode="live"')
    return web.Response(text=page, content_type="text/html")


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    app = web.Application()
    app.on_startup.append(start)
    app.add_routes([web.get("/", index), web.get("/health", health), web.get("/api/stream", stream), web.post("/api/command", command), web.static("/", HERE)])
    web.run_app(app, port=8000, access_log=None, print=None, shutdown_timeout=1)


if __name__ == "__main__":
    main()

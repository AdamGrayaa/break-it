"""What every service shares: two ports, metrics, faults on purpose, and careful calls to others.

Port 8080 is for the shop. Port 9000 is for the operators: metrics, health and faults.
Only port 8080 is ever reachable by shoppers.
"""
import asyncio
import json
import logging
import os
import random
import signal
import socket
import time

import aiohttp
import asyncpg
import redis.asyncio as redis
from aiohttp import web
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, generate_latest

from shop.breaker import Breaker

PORT, ADMIN_PORT = 8080, 9000
SLOTS = 12  # how many requests one copy works on at the same time
SLOW_BY = 8.0  # seconds added by the "slow" fault, longer than anyone wants to wait
PATIENCE = 30.0  # the timeout when protections are off, a common library default
LATE = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 4, 5, 7.5, 10, 30)

REQUESTS = Counter("shop_requests_total", "Requests answered", ["service", "result"])
SECONDS = Histogram("shop_request_seconds", "Time to answer", ["service"], buckets=LATE)
CALLS = Counter("shop_calls_total", "Calls made to other services", ["service", "to", "result"])
OPEN = Gauge("shop_breaker_open", "1 while the breaker is open", ["service", "to"])
BUSY = Gauge("shop_busy_slots", "Requests being worked on or waiting", ["service"])


class Unavailable(Exception):
    """Another service could not help."""

    def __init__(self, to):
        super().__init__(f"{to} is not available")
        self.to = to


FAILURES = (TimeoutError, OSError, aiohttp.ClientError, asyncpg.PostgresError, asyncpg.InterfaceError, redis.RedisError)


class Service:
    def __init__(self, name):
        self.name = name
        self.copy = socket.gethostname()
        self.started = time.time()
        self.fault = None  # None, "down", "slow" or "errors"
        self.protected = True  # timeouts, retries, breakers and stand-ins
        self.rush = False
        self.ready = self.leaving = False
        self.breakers = {}
        self.slots = asyncio.Semaphore(SLOTS)
        self.waiting = 0
        self.http = None
        self.jobs = []
        self.app = web.Application(middlewares=[self.front_door])
        self.log = logging.getLogger(name)

    # Answering

    @web.middleware
    async def front_door(self, request, handler):
        if self.fault == "down":
            return self.hang_up(request)
        if self.protected and self.waiting >= SLOTS * 3:
            REQUESTS.labels(self.name, "shed").inc()
            return web.json_response({"error": "busy"}, status=503)
        began, result = time.perf_counter(), "error"
        self.waiting += 1
        BUSY.labels(self.name).set(self.waiting)
        try:
            async with self.slots:
                if self.fault == "slow":
                    await asyncio.sleep(SLOW_BY)
                if self.fault == "errors" and random.random() < 0.5:
                    return web.json_response({"error": "broken on purpose"}, status=500)
                response = await handler(request)
                result = "error" if response.status >= 500 else "ok"
                if self.leaving:
                    response.force_close()  # ask for the next thing somewhere else
                return response
        except Unavailable as problem:
            return web.json_response({"error": str(problem)}, status=503)
        except OSError:
            return web.Response(status=499)  # the caller left while we were busy, so nobody reads this
        except web.HTTPException:
            result = "ok"  # not found, bad request: the service did its job
            raise
        finally:
            self.waiting -= 1
            BUSY.labels(self.name).set(self.waiting)
            REQUESTS.labels(self.name, result).inc()
            SECONDS.labels(self.name).observe(time.perf_counter() - began)

    @staticmethod
    def hang_up(request):
        if request.transport:
            request.transport.abort()
        return web.Response(status=503)

    # Calling others

    def breaker(self, to):
        return self.breakers.setdefault(to, Breaker())

    async def guard(self, to, work, timeout=1.0, retry=False):
        """Run work(), which needs `to`, without letting its trouble become ours."""
        breaker = self.breaker(to)
        for last in ([False, True] if retry and self.protected else [True]):
            if self.protected and not breaker.allows():
                CALLS.labels(self.name, to, "skipped").inc()
                raise Unavailable(to)
            try:
                async with asyncio.timeout(timeout if self.protected else PATIENCE):
                    answer = await work()
            except FAILURES as problem:
                CALLS.labels(self.name, to, "timeout" if isinstance(problem, TimeoutError) else "error").inc()
                breaker.failed()
                OPEN.labels(self.name, to).set(breaker.open and self.protected)
                if last:
                    raise Unavailable(to) from problem
                # Wait a random moment, so that callers do not all come back at once.
                await asyncio.sleep(random.uniform(0.02, 0.12))
            except BaseException:
                breaker.cancelled()
                raise
            else:
                CALLS.labels(self.name, to, "ok").inc()
                breaker.worked()
                OPEN.labels(self.name, to).set(0)
                return answer

    async def call(self, to, method, path, body=None, timeout=1.0, retry=False):
        """Ask another service. Returns (status, answer)."""

        async def work():
            async with self.http.request(method, f"http://{to}:{PORT}{path}", json=body) as response:
                if response.status >= 500:
                    raise aiohttp.ClientError(f"{to} answered {response.status}")
                return response.status, await response.json()

        return await self.guard(to, work, timeout, retry)

    # The operators' door

    async def metrics(self, _):
        return web.Response(body=generate_latest(), headers={"Content-Type": CONTENT_TYPE_LATEST})

    async def health(self, _):
        """Kubernetes sends no shoppers to a copy that answers 503 here."""
        return web.json_response(self.state(), status=200 if self.ready and not self.leaving and self.fault != "down" else 503)

    async def alive(self, _):
        return web.Response(text="alive")

    def state(self):
        return {
            "service": self.name, "copy": self.copy, "age": round(time.time() - self.started, 1),
            "fault": self.fault, "protected": self.protected, "rush": self.rush,
        }

    async def orders_from_control(self, request):
        """The control room repeats its wishes every second, so a new copy learns them at once."""
        wish = json.loads(await request.text())
        self.fault = wish.get("fault")
        self.rush = bool(wish.get("rush"))
        if self.protected != wish.get("protected", True):
            self.protected = not self.protected
            for to, breaker in self.breakers.items():
                breaker.reset()
                OPEN.labels(self.name, to).set(0)
        return web.json_response(self.state())

    async def crash(self, _):
        self.log.error("crashing on purpose")
        # A real crash: no goodbye, no clean-up, requests in progress are lost.
        asyncio.get_running_loop().call_later(0.05, os._exit, 1)
        return web.json_response({"crashing": self.copy})

    # Starting

    def every(self, seconds, job):
        """Run job() again and again. A failure is logged and tried again next time."""

        async def loop():
            while True:
                try:
                    await job()
                except Unavailable as problem:
                    self.log.warning("%s", problem)
                except Exception:
                    self.log.exception("%s failed", job.__name__)
                await asyncio.sleep(seconds)

        self.jobs.append(loop)

    @staticmethod
    async def open_door(app, port):
        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        await web.TCPSite(runner, port=port).start()

    async def main(self, setup=None):
        self.http = aiohttp.ClientSession(
            connector=aiohttp.TCPConnector(limit=0, ttl_dns_cache=1, keepalive_timeout=5),
            timeout=aiohttp.ClientTimeout(total=None),
        )
        admin = web.Application()
        admin.add_routes([
            web.get("/metrics", self.metrics), web.get("/health", self.health), web.get("/alive", self.alive),
            web.post("/wish", self.orders_from_control), web.post("/crash", self.crash),
        ])
        # The operators' door opens first: "alive, but not ready" is the truth while we wait for a database.
        await self.open_door(admin, ADMIN_PORT)
        if setup:
            await setup()
        await self.open_door(self.app, PORT)
        self.ready = True
        self.log.info("ready")
        # Kubernetes says SIGTERM when it takes a copy away. Say "not ready" first, so that no new
        # shoppers arrive, and finish what we are doing. Nobody notices a planned goodbye.
        goodbye = asyncio.Event()
        asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, goodbye.set)
        jobs = [asyncio.create_task(job()) for job in self.jobs]
        await asyncio.wait([asyncio.create_task(goodbye.wait()), *jobs], return_when=asyncio.FIRST_COMPLETED)
        self.leaving = True
        await asyncio.sleep(3)
        deadline = time.monotonic() + 10
        while self.waiting and time.monotonic() < deadline:
            await asyncio.sleep(0.1)
        self.log.info("goodbye")

    def run(self, setup=None):
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
        asyncio.run(self.main(setup))

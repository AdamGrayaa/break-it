"""Break things in a running control room and print what shoppers got.

    python -m tests.watch on payment:down catalog:slow web:crash rush
"""
import asyncio
import json
import sys

import aiohttp

ROOM = "http://localhost:8000"


async def frames(http):
    async with http.get(f"{ROOM}/api/stream", timeout=aiohttp.ClientTimeout(total=None)) as stream:
        async for line in stream.content:
            if line.startswith(b"data: "):
                yield json.loads(line[6:])


async def order(http, **what):
    async with http.post(f"{ROOM}/api/command", json=what) as answer:
        assert answer.status == 200, await answer.text()


def split(frame):
    """How many of 100 shoppers got the real thing, a stand-in, or an error."""
    total = {key: sum(kind.get(key, 0) for kind in frame["visits"].values()) for key in ("ok", "stand_in", "failed")}
    everyone = sum(total.values()) or 1
    return {key: round(100 * value / everyone) for key, value in total.items()}


async def well(http, limit=60):
    """Wait until shoppers get what they came for, for five seconds in a row. False if that never happens."""
    start, calm = None, 0
    async for frame in frames(http):
        start = start or frame["time"]
        got = split(frame)
        fine = got["failed"] < 2 and got["stand_in"] < 2 and frame["visits"]["checkout"].get("ok", 0) > 1
        calm = calm + 1 if fine else 0
        if calm == 5:
            return True
        if frame["time"] - start > limit:
            return False


async def trial(http, what, protected, seconds=11, rest=7):
    """Break one thing for a while, fix it, and return the last picture before the fix and after it."""
    await order(http, do="protect", on=protected)
    target, _, fault = what.partition(":")
    if target == "rush":
        await order(http, do="rush", on=True)
    elif fault == "crash":
        await order(http, do="crash", service=target)
    else:
        await order(http, do="break", service=target, fault=fault)
    before, during, after, start, alarms = None, None, None, None, set()
    async for frame in frames(http):
        start = start or frame["time"]
        before = before or frame
        alarms |= set(frame["alarms"])
        if frame["time"] - start < seconds:
            during = frame
        elif after is None:
            await order(http, do="fix-all")
            after = frame
        elif frame["time"] - start > seconds + rest:
            return {"during": split(during), "wait": during["wait"], "alarms": alarms, "after": split(frame),
                    "failed": frame["failed_total"] - before["failed_total"], "orders": during["orders"], "frame": during, "end": frame}


async def main(protected, *trials):
    async with aiohttp.ClientSession() as http:
        for what in trials:
            seen = await trial(http, what, protected)
            print(f"{what:16}", "on " if protected else "off", seen["during"], f"wait {seen['wait']:.2f}s failed {seen['failed']:.0f}",
                  {k: v for k, v in seen["orders"].items() if k != "paid"}, "after", seen["after"], *sorted(seen["alarms"]), flush=True)
        await order(http, do="protect", on=True)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1] == "on", *sys.argv[2:]))

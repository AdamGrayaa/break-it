"""Run every drill against the real, running shop and check that its answer is true.

    python -m tests.live          the six drills, about three minutes
    python -m tests.live payment:down   only this one
    python -m tests.live rush     rush hour on Kubernetes: copies must be added
"""
import asyncio
import sys

import aiohttp

from tests.watch import frames, order, split, trial, well


def visits(frame, kind, result):
    return frame["visits"][kind][result]


CHECKS = [
    ("payment:down", True, 12, "orders are accepted, nobody gets an error",
     lambda seen: seen["failed"] == 0 and seen["orders"]["waiting"] > 5 and seen["end"]["orders"]["waiting"] < seen["orders"]["waiting"]),
    ("mail:down", True, 14, "mails wait, nobody gets an error, then they go out",
     lambda seen: seen["failed"] == 0 and seen["orders"]["mails"] > 15 and seen["end"]["orders"]["mails"] < 10),
    ("web:crash", True, 6, "a handful of errors, then both copies are back",
     lambda seen: seen["failed"] < 40 and sum(copy["up"] for copy in seen["end"]["services"]["web"]["copies"]) >= 2),
    ("stock:slow", True, 14, "people still browse, and quickly",
     lambda seen: visits(seen["frame"], "browse", "failed") < 0.5 and visits(seen["frame"], "browse", "stand_in") > 5 and seen["wait"] < 1.5),
    ("database:down", True, 12, "people browse but cannot order",
     lambda seen: visits(seen["frame"], "browse", "failed") < 0.5 and visits(seen["frame"], "checkout", "ok") < 0.3 and visits(seen["frame"], "checkout", "failed") > 1),
    ("stock:slow", False, 18, "without protections everyone is stuck", lambda seen: seen["during"]["failed"] > 80),
]


async def drills(http):
    good = True
    only = [name for name in sys.argv[1:] if ":" in name]
    for what, protected, seconds, claim, check in CHECKS:
        if only and what not in only:
            continue
        # Every drill starts with a healthy shop, so one drill cannot spoil the next.
        if not await well(http):
            print("WRONG", f"the shop was not well again before {what}", flush=True)
            good = False
        # Off protections leaves a long line of stuck requests behind, so that drill comes last.
        # The bank needs a moment to be trusted again: a readiness check, then the breaker's rest.
        seen = await trial(http, what, protected, seconds, rest=15 if what == "payment:down" else 7)
        right = check(seen)
        good &= right
        print("ok  " if right else "WRONG", f"{what:14}", claim, seen["during"], f"{seen['failed']:.0f} failed", seen["orders"], "afterwards", seen["end"]["orders"], flush=True)
        if not right:
            print("      visits each second:", seen["frame"]["visits"], flush=True)
    recovered = await well(http)
    print("ok   " if recovered else "WRONG", "the shop is well again after the last drill", flush=True)
    return good and recovered


async def rush(http):
    if not await well(http):
        print("WRONG the shop was not well before the rush", flush=True)
        return False
    await order(http, do="rush", on=True)
    start, first, most, hurt, calm = None, None, 0, 0, 0
    async for frame in frames(http):
        start = start or frame["time"]
        copies = sum(copy["up"] for copy in frame["services"]["web"]["copies"])
        first = first or copies
        failed = split(frame)["failed"]
        hurt = max(hurt, failed)
        calm = calm + 1 if failed < 3 else 0
        if copies > most:
            most = copies
            print(f"{frame['time'] - start:4.0f} s  {copies} copies, {failed}% of visits fail", flush=True)
        if (most > first and calm > 7 and frame["time"] - start > 20) or frame["time"] - start > 110:
            print(f"{frame['time'] - start:4.0f} s  {copies} copies, {failed}% of visits fail. Worst moment: {hurt}%")
            return most > first and calm > 7


async def main():
    async with aiohttp.ClientSession() as http:
        try:
            return await (rush if "rush" in sys.argv else drills)(http)
        finally:
            await order(http, do="fix-all")
            await order(http, do="protect", on=True)


if __name__ == "__main__":
    sys.exit(0 if asyncio.run(main()) else 1)

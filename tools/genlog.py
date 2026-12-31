#!/usr/bin/env python3
"""Writes a test log of a given size and prints what a viewer should find in it.

    tools/genlog.py big.log 500        # 500 MB of server log
    tools/genlog.py big.jsonl 500 --json
"""
import argparse
import json
import random
import time

p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
p.add_argument("path")
p.add_argument("megabytes", type=float)
p.add_argument("--json", action="store_true", help="JSON lines instead of plain text")
p.add_argument("--seed", type=int, default=1)
a = p.parse_args()

rng = random.Random(a.seed)
START = 1798675200  # 2026-12-31 00:00:00
SERVICES = ["api", "auth", "billing", "search", "queue", "mailer"]
PATHS = ["/v1/orders", "/v1/orders/8812", "/login", "/healthz", "/v2/search?q=ünïcode", "/export/日本"]
TEXT = {
    "INFO": ["request done", "cache filled", "job finished", "user signed in"],
    "DEBUG": ["pool has 14 idle connections", "retry not needed", "using cached token"],
    "WARN": ["slow query", "retrying after a timeout", "disk is 91% full"],
    "ERROR": ["connection refused by upstream", "payment was declined", "could not write checkpoint"],
}
FRAMES = "\tat app.Orders.load(Orders.java:88)\n\tat app.Http.handle(Http.java:41)\n"


def body(level):
    """The part of an entry after its timestamp, and the number of stack-trace lines in it."""
    service, path = rng.choice(SERVICES), rng.choice(PATHS)
    text, took, trace = rng.choice(TEXT[level]), rng.randrange(1, 900), f"{rng.getrandbits(64):016x}"
    if a.json:
        rest = json.dumps({"level": level.lower(), "service": service, "msg": text, "path": path, "ms": took,
                           "trace": trace}, ensure_ascii=False)
        return f'", {rest[1:]}\n'.encode(), 0, text == NEEDLE
    line = f" {level:5} [{service}] {text} path={path} ms={took} trace={trace}\n"
    frames = level == "ERROR" and rng.random() < 0.5
    return (line + (FRAMES if frames else "")).encode(), 2 if frames else 0, text == NEEDLE


NEEDLE = "payment was declined"
LEVELS = list(TEXT)
# Bodies are drawn from a pool: building millions of them one by one would take minutes.
POOL = 4096
pool = {level: [body(level) for _ in range(POOL)] for level in LEVELS}
millis = [f"{ms:03}".encode() for ms in range(1000)]
before = b'{"time":"' if a.json else b""

totals = dict.fromkeys(LEVELS, 0)
lines = needles = written = second = 0
limit = int(a.megabytes * 1e6)
# Errors come in bursts, so that the timeline has something to show.
bursts = [rng.random() for _ in range(6)]
PER_SECOND = 400
with open(a.path, "wb", buffering=1 << 20) as out:
    while written < limit:
        near = any(abs(written / limit - b) < 0.012 for b in bursts)
        weights = [2, 23, 75, 0.3]
        if near:
            weights = [40, 10, 20, 30]
        when = before + time.strftime("%Y-%m-%d %H:%M:%S.", time.gmtime(START + second)).encode()
        chunk = []
        for i, level in enumerate(rng.choices(["WARN", "DEBUG", "INFO", "ERROR"], weights, k=PER_SECOND)):
            text, frames, needle = pool[level][int(rng.random() * POOL)]
            chunk += (when, millis[i * 1000 // PER_SECOND], text)
            totals[level] += 1 + frames
            lines += 1 + frames
            needles += needle
        second += 1
        written += out.write(b"".join(chunk))

print(f"{written:,} bytes, {lines:,} lines")
print(", ".join(f"{k.lower()} {v:,}" for k, v in totals.items()), "(stack-trace lines count as errors)")
print(f'"{NEEDLE}" is on {needles:,} lines')

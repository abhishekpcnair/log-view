#!/usr/bin/env python3
"""Puts the page, its worker and the wasm core into one HTML file."""
import base64
import pathlib
import sys

root = pathlib.Path(__file__).resolve().parent.parent
wasm, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
page = (root / "web/index.html").read_text()
for slot, text in {
    "/*STYLE*/": (root / "web/style.css").read_text(),
    "/*WASM*/": base64.b64encode(wasm.read_bytes()).decode(),
    "/*WORKER*/": (root / "web/worker.js").read_text(),
    "/*APP*/": (root / "web/app.js").read_text(),
}.items():
    assert page.count(slot) == 1 and "</script" not in text, slot
    page = page.replace(slot, text)
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(page)
print(f"{out}: {out.stat().st_size:,} bytes, of which the core is {wasm.stat().st_size:,}")

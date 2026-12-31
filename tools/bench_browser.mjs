// Times the built page in a headless Chrome of its own, opened from disk, and adds a row to BENCHMARKS.md.
//     node tools/bench_browser.mjs big.log [search text] [--shot page.png]
// Set CHROME to the browser's path if it isn't found.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir, totalmem, type } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const shotAt = args.indexOf("--shot");
const shot = shotAt < 0 ? null : args.splice(shotAt, 2)[1];
const [path, needle = "payment was declined"] = args;
if (!path) { console.error("usage: node tools/bench_browser.mjs FILE [TEXT] [--shot PNG]"); process.exit(2); }
const RUNS = 5;
const chrome = [
  process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find((p) => p && existsSync(p));
if (!chrome) { console.error("Chrome not found: set CHROME"); process.exit(2); }

const root = new URL("../", import.meta.url);
const profile = mkdtempSync(join(tmpdir(), "log-view-"));
const browser = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const closed = new Promise((done) => browser.on("exit", done));

try {
  const port = await new Promise((done, fail) => {
    let text = "";
    browser.stderr.on("data", (d) => { text += d; const m = /127\.0\.0\.1:(\d+)/.exec(text); if (m) done(m[1]); });
    setTimeout(() => fail(new Error("Chrome did not start")), 20000).unref();
  });
  const get = async (what) => (await fetch(`http://127.0.0.1:${port}/json/${what}`)).json();
  const page = (await get("list")).find((t) => t.type === "page");
  const { Browser } = await get("version");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done) => { socket.onopen = done; });
  const waiting = new Map();
  let last = 0;
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) return;
    const [done, fail] = waiting.get(m.id);
    if (m.error) fail(new Error(m.error.message)); else done(m.result);
  };
  const send = (method, params = {}) => new Promise((done, fail) => {
    waiting.set(++last, [done, fail]);
    socket.send(JSON.stringify({ id: last, method, params }));
  });
  const run = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  const time = async (key) => {
    const limit = performance.now() + 120000;
    while (!await run(`document.body.dataset.${key}`)) {
      if (performance.now() > limit) throw new Error(`no ${key} after two minutes`);
      await new Promise((r) => setTimeout(r, 50));
    }
    return Number(await run(`document.body.dataset.${key}`));
  };
  const median = (xs) => xs.sort((a, b) => a - b)[xs.length >> 1];
  const cell = (xs) => `${(median(xs) / 1000).toFixed(2)} s (${(xs[0] / 1000).toFixed(2)} to ${(xs.at(-1) / 1000).toFixed(2)})`;

  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send("Page.enable");
  await send("Page.navigate", { url: new URL("dist/log-view.html", root).href });
  await new Promise((r) => setTimeout(r, 1000));
  const index = [], search = [];
  for (let i = 0; i < RUNS; i++) {
    await run("delete document.body.dataset.ms");
    const { root: dom } = await send("DOM.getDocument");
    const { nodeId } = await send("DOM.querySelector", { nodeId: dom.nodeId, selector: "#file" });
    await send("DOM.setFileInputFiles", { nodeId, files: [resolve(path)] });
    index.push(await time("ms"));
    await run(`delete document.body.dataset.searchMs; $("query").value = ${JSON.stringify(needle)}; search()`);
    search.push(await time("searchMs"));
  }
  const [lines, hits] = await run("[info.lines, info.shownHits]");
  if (shot) {
    await new Promise((r) => setTimeout(r, 1000));
    writeFileSync(shot, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }
  const size = statSync(path).size;
  const row = [
    new Date().toISOString().slice(0, 10), `${(size / 1e6).toFixed(0)} MB, ${lines.toLocaleString("en")} lines`,
    cell(index), `${cell(search)}, ${hits.toLocaleString("en")} lines`,
    `${cpus()[0].model.trim()}, ${Math.round(totalmem() / 2 ** 30)} GB, ${type()} ${release()}, ${Browser}`,
  ];
  const file = new URL("BENCHMARKS.md", root);
  if (!existsSync(file)) {
    writeFileSync(file, `# Benchmarks

Written by \`tools/bench_browser.mjs\`: the built page in headless Chrome, opened from disk. Each time is the
median of ${RUNS} runs, with the fastest and slowest in brackets. The file is usually in the system's cache.
MB is 10^6 bytes.

| Date | File | Index | Search, any case | Machine |
|---|---|---|---|---|
`);
  }
  appendFileSync(file, `| ${row.join(" | ")} |\n`);
  console.log(row.join("\n"));
  await send("Browser.close").catch(() => {});
} finally {
  await Promise.race([closed, new Promise((r) => setTimeout(r, 3000))]);
  browser.kill();
  await new Promise((r) => setTimeout(r, 500));
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold a file */ }
  process.exit();
}

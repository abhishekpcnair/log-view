"use strict";
const $ = (id) => document.getElementById(id);
const LINE = 20;
const LEVELS = [[1, "Error"], [2, "Warn"], [3, "Info"], [4, "Debug"], [0, "No level"]];
const LETTERS = " EWID"; // a level must be readable without its colour
const INK = "#1b2226", RED = "#b3261e", BROWN = "#855a00", MARK = "#d9a900", PALE = "#d5dadd";
const count = new Intl.NumberFormat("en");

let file = null;
let info = null; // the latest counts from the worker
let shown = 0; // lines the filters let through
let top_ = 0; // position of the first line on screen, with a fraction
let current = -1; // the line last jumped to or opened
let opened = null; // the row in the detail pane
let block = { from: 0, rows: [] }; // the rows fetched last
let stale = false; // the block is still worth drawing, but newer rows should replace it
let view = 0; // goes up when positions stop meaning what they did: a new file or filter
let levels = 31, only = false, matchCase = false, query = "";
let nth = 0; // which match we are on, from 1
let busy = ""; // "index" or "search"
let railData = null, buckets = null;

// ---- worker ----

const worker = new Worker(URL.createObjectURL(new Blob([$("worker").textContent], { type: "text/javascript" })));
const waiting = new Map();
let lastId = 0;
const ask = (op, args) => new Promise((done) => {
  waiting.set(++lastId, done);
  worker.postMessage({ op, id: lastId, ...args });
});
worker.onmessage = ({ data }) => {
  if (data.op === "reply") {
    waiting.get(data.id)(data.value);
    waiting.delete(data.id);
  } else {
    news[data.op](data);
  }
};
const news = {
  progress(m) {
    busy = m.what;
    take(m);
    if (busy === "index") {
      describe(`reading, ${Math.floor(m.done / file.size * 100)}%`);
    } else {
      $("found").textContent = `${count.format(m.shownHits)} so far`;
    }
  },
  indexed(m) {
    busy = "";
    take(m);
    describe(`indexed in ${seconds(m.ms)}`);
    document.body.dataset.ms = m.ms;
  },
  searched(m) {
    busy = "";
    take(m);
    document.body.dataset.searchMs = m.ms;
    nth = 0;
    if (m.text && m.shownHits) jump(false, true); else tally();
  },
  failed(m) {
    busy = "";
    waiting.clear();
    fetching = marksDue = false;
    file = null;
    document.body.className = "empty";
    $("detail").hidden = true;
    $("about").textContent = `${m.why}. Open the file again to retry`;
  },
};
{
  const raw = atob($("core").textContent.trim());
  const wasm = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) wasm[i] = raw.charCodeAt(i);
  worker.postMessage({ op: "start", wasm }, [wasm.buffer]);
}

// ---- opening ----

function load(f) {
  if (!f) return;
  file = f;
  info = null;
  shown = 0;
  top_ = 0;
  current = -1;
  nth = 0;
  levels = 31;
  only = false;
  query = "";
  $("query").value = "";
  $("found").textContent = "";
  $("only").ariaPressed = "false";
  reset();
  railData = buckets = null;
  $("detail").hidden = true;
  $("sheet").scrollLeft = 0;
  document.body.className = "";
  document.title = `${f.name} · log-view`;
  delete document.body.dataset.ms;
  describe("reading");
  worker.postMessage({ op: "open", file: f });
  $("sheet").focus();
}

const pick = () => $("file").click();
$("open").onclick = $("pick").onclick = pick;
$("file").onchange = (e) => { load(e.target.files[0]); e.target.value = ""; };
addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("drop"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("drop"); });
addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("drop");
  load(e.dataTransfer.files[0]);
});

// ---- what the worker tells us ----

function take(m) {
  info = m;
  shown = m.shown;
  drawLevels();
  tally();
  stale = true;
  refresh();
}

/** Forgets the rows on screen. */
function reset() {
  view++;
  block = { from: 0, rows: [] };
}

let marksDue = false;
/** Asks for the rail and timeline again, at most one request at a time. */
async function refresh() {
  draw();
  if (marksDue) return;
  marksDue = true;
  const f = file;
  const [r, t] = await Promise.all([ask("rail", { size: Math.max(1, $("rail").clientHeight) }), ask("timeline")]);
  marksDue = false;
  if (f !== file) return refresh();
  railData = r;
  buckets = t;
  drawRail();
  drawTimeline();
}

function describe(state) {
  const b = document.createElement("b");
  b.textContent = file.name;
  const facts = [bytes(file.size)];
  if (info) facts.push(`${count.format(info.lines)} lines`);
  if (info && info.json) facts.push("JSON lines");
  facts.push(state);
  $("about").replaceChildren(b, `  ${facts.join(", ")}`);
}

function bytes(n) {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let u = 0;
  while (n >= 1000 && u < 4) { n /= 1000; u++; }
  return `${u && n < 100 ? n.toFixed(1) : Math.round(n)} ${units[u]}`;
}
const seconds = (ms) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;

function tally() {
  const n = info ? info.shownHits : 0;
  const text = !query ? "" : busy === "index" ? "after reading"
    : !n ? "no matching lines" : nth ? `${count.format(nth)} of ${count.format(n)} lines` : `${count.format(n)} lines`;
  $("found").textContent = text;
  $("back").disabled = $("next").disabled = !n;
  $("only").disabled = !query && !only;
  const none = info && !shown && !busy;
  $("nothing").hidden = !none;
  $("nothing").textContent = !none ? "" : info.lines ? "No line passes these filters" : "This file is empty";
}

// ---- search and filters ----

let typing = 0;
function search() {
  query = $("query").value;
  nth = 0;
  busy = busy || (query ? "search" : "");
  worker.postMessage({ op: "search", text: query, fold: !matchCase });
  if (!query && only) toggleOnly();
  if (query) $("found").textContent = busy === "index" ? "after reading" : "searching";
}
$("query").oninput = () => { clearTimeout(typing); typing = setTimeout(search, 250); };
$("query").onkeydown = (e) => {
  if (e.key === "Enter") {
    if ($("query").value !== query) { clearTimeout(typing); search(); } else jump(e.shiftKey);
  } else if (e.key === "Escape") {
    $("sheet").focus();
  }
};
$("case").onclick = () => {
  matchCase = !matchCase;
  $("case").ariaPressed = matchCase;
  if (query) search();
};
$("next").onclick = () => jump(false);
$("back").onclick = () => jump(true);

/** Goes to the next match from the current line, or from the top of the screen, and around the end. */
async function jump(back, fromTop) {
  const f = file;
  const start = fromTop || current < 0 ? await topLine() : back ? current : current + 1;
  const hit = await ask("hit", { line: start, back }) || await ask("hit", { line: back ? info.lines : 0, back });
  if (!hit || f !== file) return;
  nth = hit.nth + 1;
  current = hit.line;
  bringTo(hit.at);
  tally();
}

/** The first line on screen, asked for because the rows drawn may be a moment old. */
async function topLine() {
  const { rows: [row] } = await ask("rows", { from: Math.floor(top_), count: 1 });
  return row ? row.line : 0;
}

function bringTo(at) {
  const fits = $("sheet").clientHeight / LINE;
  if (at < top_ + 1 || at > top_ + fits - 3) top_ = at - Math.floor(fits / 3);
  draw();
}

function toggleOnly() {
  only = !only;
  $("only").ariaPressed = only;
  filter();
}
$("only").onclick = toggleOnly;

let asked = 0;
async function filter() {
  const mine = ++asked;
  // Keep the current line in place if it is on screen, or else the top one.
  const inSight = pool.some((el) => !el.hidden && el.row && el.row.line === current);
  const anchor = inSight ? current : await topLine();
  if (mine !== asked) return;
  const m = await ask("show", { levels, onlyHits: only, anchor });
  if (mine !== asked) return;
  nth = 0;
  top_ = Math.max(0, inSight ? m.at - 5 : m.at);
  reset();
  take(m);
}

const chips = LEVELS.map(([bit, name]) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `l${bit}`;
  b.append(document.createElement("i"), Object.assign(document.createElement("span"), { textContent: name }), document.createElement("small"));
  b.onclick = (e) => {
    // Alt-click shows one level alone.
    levels = e.altKey ? 1 << bit : levels ^ 1 << bit;
    drawLevels();
    filter();
  };
  b.title = "Alt-click to show this level alone";
  $("levels").append(b);
  return b;
});
function drawLevels() {
  LEVELS.forEach(([bit], i) => {
    chips[i].ariaPressed = Boolean(levels >> bit & 1);
    chips[i].lastChild.textContent = info ? count.format(info.counts[bit]) : "";
  });
}

// ---- the sheet ----
// Browsers cap how tall an element can be, well below what millions of lines need, so there is no
// tall element: `top_` is the position, and wheel, keys, touch and the rail move it.

let frame = 0;
function draw() {
  frame = frame || requestAnimationFrame(() => { frame = 0; paint(); });
}

let fetching = false;
async function fetchRows(from, n) {
  if (fetching) return;
  fetching = true;
  const mine = view;
  stale = false;
  const got = await ask("rows", { from, count: n });
  fetching = false;
  if (mine === view) block = got;
  draw();
}

const pool = [];
function paint() {
  if (!file) return;
  const sheet = $("sheet");
  const fits = sheet.clientHeight / LINE;
  top_ = Math.max(0, Math.min(top_, shown - Math.floor(fits)));
  const first = Math.floor(top_);
  const need = Math.min(Math.ceil(fits) + 1, shown - first);
  if (need > 0 && (stale || first < block.from || first + need > block.from + block.rows.length)) {
    fetchRows(Math.max(0, first - 40), need + 80);
  }
  while (pool.length < need) {
    const el = document.createElement("div");
    el.append(...["no", "lv"].map((className) => Object.assign(document.createElement("span"), { className })), Object.assign(document.createElement("span"), { className: "tx" }));
    $("wide").append(el);
    pool.push(el);
  }
  const digits = String(info ? info.lines : 0).length;
  pool.forEach((el, i) => {
    const at = first + i;
    const row = i < need ? block.rows[at - block.from] : null;
    el.hidden = i >= need;
    if (i >= need) return;
    el.style.transform = `translateY(${Math.round((at - top_) * LINE)}px)`;
    // Every second group of three lines is shaded, and the shading scrolls with the text.
    el.className = `row l${row ? row.flag & 7 : 0}${Math.floor(at / 3) % 2 ? "" : " bar"}${row && row.line === current ? " now" : ""}`;
    if (el.row === row && el.query === query + matchCase) return;
    el.row = row;
    el.query = query + matchCase;
    el.firstChild.textContent = (row ? String(row.line + 1) : "").padStart(digits);
    el.children[1].textContent = row && !(row.flag & 8) ? LETTERS[row.flag & 7] : "";
    el.lastChild.replaceChildren(...(row ? marked(row) : []));
  });
  $("wide").style.width = `${Math.max(0, ...pool.map((el) => el.hidden ? 0 : el.offsetWidth))}px`;
  $("wide").style.height = `${sheet.clientHeight}px`;
  drawRail();
}

const lowered = (s) => s.replace(/[A-Z]+/g, (x) => x.toLowerCase());
/** The row's text with each match in a <mark>. */
function marked(row) {
  const out = [];
  let at = 0;
  if (query && row.flag & 16) {
    const text = matchCase ? row.text : lowered(row.text);
    const needle = matchCase ? query : lowered(query);
    for (let i; out.length < 400 && (i = text.indexOf(needle, at)) >= 0; at = i + needle.length) {
      const m = document.createElement("mark");
      m.textContent = row.text.slice(i, i + needle.length);
      out.push(row.text.slice(at, i), m);
    }
  }
  out.push(row.text.slice(at));
  if (row.more) out.push(Object.assign(document.createElement("span"), { className: "more", textContent: `  … ${bytes(row.more)} more` }));
  return out;
}

const move = (by) => { top_ += by; draw(); };
$("sheet").addEventListener("wheel", (e) => {
  if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 1 : e.deltaMode === 2 ? $("sheet").clientHeight / LINE : 1 / LINE;
  move(e.deltaY * unit);
}, { passive: false });

let touch = null;
$("sheet").addEventListener("pointerdown", (e) => { touch = e.pointerType === "touch" ? e.clientY : null; });
$("sheet").addEventListener("pointermove", (e) => {
  if (touch === null) return;
  move((touch - e.clientY) / LINE);
  touch = e.clientY;
});
for (const end of ["pointerup", "pointercancel"]) $("sheet").addEventListener(end, () => { touch = null; });

function keys(e) {
  const page = Math.floor($("sheet").clientHeight / LINE) - 1;
  const by = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, " ": e.shiftKey ? -page : page, Home: -Infinity, End: Infinity }[e.key];
  if (by === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  if (by === Infinity) top_ = shown;
  else if (by === -Infinity) top_ = 0;
  else top_ += by;
  draw();
}
addEventListener("keydown", (e) => {
  if (!file || e.target.matches("input") && e.key !== "Escape") return;
  if (e.key === "/" || e.key === "f" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $("query").focus();
    $("query").select();
  } else if (e.key === "Escape" && !$("detail").hidden) {
    shut();
  } else if (!e.target.closest("#detail") && !(e.key === " " && e.target.matches("button"))) {
    keys(e);
  }
});
new ResizeObserver(() => { if (file && info) refresh(); }).observe($("sheet"));

// ---- the rail: scroll bar and map of the file in one ----

/** Fits a canvas to its size on screen and returns its context, in CSS pixels. */
function fit(canvas) {
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const c = canvas.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return [c, w, h];
}

function thumb(h) {
  const fits = Math.min(1, $("sheet").clientHeight / LINE / Math.max(1, shown));
  const size = Math.max(24, h * fits);
  const span = Math.max(1, shown - Math.floor($("sheet").clientHeight / LINE));
  return { size, y: Math.min(1, top_ / span) * (h - size), span };
}

function drawRail() {
  const [c, w, h] = fit($("rail"));
  const n = railData ? railData.length / 3 : 0;
  const third = (w - 8) / 3;
  for (let i = 0; i < n; i++) {
    [RED, BROWN, MARK].forEach((color, k) => {
      const v = railData[i * 3 + k];
      if (!v) return;
      c.globalAlpha = 0.25 + 0.75 * Math.sqrt(v / 255);
      c.fillStyle = color;
      c.fillRect(4 + k * third, i * h / n, third - 1, Math.max(1, h / n));
    });
  }
  c.globalAlpha = 1;
  const t = thumb(h);
  c.fillStyle = "rgb(27 34 38 / 10%)";
  c.fillRect(1, t.y, w - 2, t.size);
  c.strokeStyle = INK;
  c.strokeRect(1.5, Math.round(t.y) + .5, w - 3, Math.round(t.size) - 1);
  $("rail").ariaValueMax = Math.max(0, shown - 1);
  $("rail").ariaValueNow = Math.floor(top_);
}

let grip = null;
$("rail").onpointerdown = (e) => {
  const t = thumb($("rail").clientHeight);
  $("rail").setPointerCapture(e.pointerId);
  grip = e.offsetY >= t.y && e.offsetY <= t.y + t.size ? e.offsetY - t.y : t.size / 2;
  $("rail").onpointermove(e);
};
$("rail").onpointermove = (e) => {
  if (grip === null) return;
  const h = $("rail").clientHeight, t = thumb(h);
  top_ = (e.offsetY - grip) / Math.max(1, h - t.size) * t.span;
  draw();
};
$("rail").onpointerup = $("rail").onpointercancel = () => { grip = null; };
$("rail").addEventListener("wheel", (e) => { e.preventDefault(); move(e.deltaY / LINE); }, { passive: false });

// ---- the timeline ----

let columns = [], hover = -1;
function drawTimeline() {
  const [c, w, h] = fit($("timeline"));
  const [from, , to] = $("axis").children;
  columns = [];
  $("when").hidden = !info || info.lo < 0;
  if (!buckets || !info || info.lo < 0) return;
  const start = Math.floor((info.lo - info.base) / info.width);
  const end = Math.floor((info.hi - info.base) / info.width) + 1;
  const per = Math.max(1, Math.ceil((end - start) / (w / 5)));
  for (let i = start; i < end; i += per) {
    const col = { time: info.base + i * info.width, lines: 0, errors: 0, warns: 0, line: -1 };
    let calm = -1;
    for (let j = i; j < Math.min(i + per, end); j++) {
      const [lines, errors, warns, line] = buckets.slice(j * 4, j * 4 + 4);
      col.lines += lines;
      col.errors += errors;
      col.warns += warns;
      if (errors && col.line < 0) col.line = line;
      if (lines && calm < 0) calm = line;
    }
    if (col.line < 0) col.line = calm;
    columns.push(col);
  }
  const step = w / columns.length;
  const most = Math.max(1, ...columns.map((x) => x.lines));
  const worst = Math.max(1, ...columns.map((x) => x.errors));
  columns.forEach((x, i) => {
    c.fillStyle = i === hover ? "#aab3b8" : PALE;
    const tall = x.lines && Math.max(1, x.lines / most * h);
    c.fillRect(i * step, h - tall, Math.max(1, step - 1), tall);
    c.fillStyle = RED;
    const red = x.errors && Math.max(2, x.errors / worst * h * .8);
    c.fillRect(i * step, h - red, Math.max(1, step - 1), red);
  });
  from.textContent = stamp(info.lo);
  to.textContent = stamp(info.hi);
  read();
}
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

function read() {
  const x = columns[hover];
  $("reading").textContent = x
    ? `${stamp(x.time)}  ${count.format(x.errors)} errors, ${count.format(x.warns)} warnings, ${count.format(x.lines)} lines`
    : "Errors in red over all lines, each to its own scale";
}
const columnAt = (e) => Math.floor(e.offsetX / $("timeline").clientWidth * columns.length);
$("timeline").onpointermove = (e) => { hover = columnAt(e); drawTimeline(); };
$("timeline").onpointerleave = () => { hover = -1; drawTimeline(); };
$("timeline").onclick = async (e) => {
  const x = columns[columnAt(e)];
  if (!x || x.line < 0) return;
  const place = await ask("place", { line: x.line });
  current = x.line;
  nth = 0;
  top_ = place.at - 5;
  tally();
  draw();
};

// ---- one line in full ----

$("wide").onclick = async (e) => {
  const el = e.target.closest(".row");
  if (!el || !el.row || String(getSelection())) return;
  const row = opened = el.row;
  current = row.line;
  const d = await ask("detail", { row });
  if (opened !== row) return;
  $("which").textContent = `Line ${count.format(row.line + 1)}, ${bytes(row.end - row.start)}`;
  $("detail").lastElementChild.textContent = (d.pretty || d.text) + (d.more ? `\n… ${bytes(d.more)} more` : "");
  $("copy").onclick = () => navigator.clipboard.writeText(d.text);
  $("detail").hidden = false;
  draw();
};
function shut() {
  opened = null;
  $("detail").hidden = true;
  $("sheet").focus();
}
$("close").onclick = shut;

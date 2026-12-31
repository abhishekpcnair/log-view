"use strict";
// Holds the file and the Blood core. The page only ever asks for the rows it is about to draw.

const SLICE = 8 << 20; // bytes read from the file at a time
const AHEAD = 4; // slices being read at once
const SHOWN = 4096; // bytes of a line drawn in the list
const DETAIL = 1 << 20; // bytes of a line drawn in the detail pane
const ROW = 4;

let module, core, handle, file;
let io = 0; // a SLICE-sized buffer in wasm memory
let run = 0; // goes up when a new file or search makes the running one stale
let indexed = false;
let levels = 31, onlyHits = false;
let wanted = null; // a search asked for before the index was ready

const decoder = new TextDecoder();
const encoder = new TextEncoder();

function fresh() {
  core = new WebAssembly.Instance(module, {}).exports;
  if (core.__wasm_call_ctors) core.__wasm_call_ctors();
  handle = core.log_new();
  io = alloc(SLICE);
  if (!handle) throw new Error("The core did not start");
}

function alloc(n) {
  const p = core.blood_alloc(n, 16) >>> 0;
  if (!p) throw new Error("Out of memory");
  return p;
}

// Memory may move when it grows, so views are made right before they are used.
function withBuffer(n, use) {
  const p = alloc(n);
  try { return use(p); } finally { core.blood_free(p, n); }
}
const floats = (n, call) => withBuffer(n * 8, (p) => {
  call(p);
  return new Float64Array(core.memory.buffer, p, n).slice();
});
const put = (bytes, p) => new Uint8Array(core.memory.buffer, p, bytes.length).set(bytes);

function stats() {
  const s = floats(12, (p) => core.log_stats(handle, p, 12));
  return {
    lines: s[0], counts: [...s.slice(1, 6)], shownHits: s[6], json: s[7] === 1,
    lo: s[8], hi: s[9], base: s[10], width: s[11],
  };
}

function show() {
  const shown = core.log_show(handle, levels, onlyHits ? 1 : 0);
  return { shown, ...stats() };
}

/** Reads the file in order, a few slices ahead of `use`: one read at a time takes over twice as long. */
async function eachSlice(mine, use) {
  const reads = [];
  let asked = 0, done = 0, told = performance.now(), pause = 200;
  while (done < file.size) {
    while (reads.length < AHEAD && asked < file.size) {
      const read = file.slice(asked, asked + SLICE).arrayBuffer();
      read.catch(() => {}); // reported when awaited
      reads.push(read);
      asked += SLICE;
    }
    const bytes = new Uint8Array(await reads.shift());
    if (mine !== run) return false;
    done += bytes.length;
    put(bytes, io);
    use(bytes.length);
    const now = performance.now();
    if (now - told > pause) {
      postMessage({ op: "progress", what: indexed ? "search" : "index", done, ...show() });
      told = performance.now();
      pause = Math.max(200, 20 * (told - now)); // counting takes longer as lines add up
    }
  }
  return true;
}

async function open(f) {
  const mine = ++run;
  file = f;
  indexed = false;
  wanted = null;
  levels = 31;
  onlyHits = false;
  fresh();
  const t0 = performance.now();
  if (!await eachSlice(mine, (n) => core.log_feed(handle, io, n))) return;
  core.log_finish(handle);
  indexed = true;
  postMessage({ op: "indexed", ms: performance.now() - t0, ...show() });
  if (wanted) await search(wanted);
}

async function search(q) {
  if (!indexed) { wanted = q; return; }
  const mine = ++run;
  const needle = encoder.encode(q.text);
  withBuffer(needle.length || 1, (p) => {
    put(needle, p);
    core.log_search(handle, p, needle.length, q.fold ? 1 : 0);
  });
  const t0 = performance.now();
  if (needle.length && !await eachSlice(mine, (n) => core.log_search_feed(handle, io, n))) return;
  postMessage({ op: "searched", text: q.text, ms: performance.now() - t0, ...show() });
}

async function rows(from, count) {
  const at = file;
  const cells = floats(count * ROW, (p) => { count = core.log_rows(handle, from, p, count * ROW); });
  const list = [];
  for (let i = 0; i < count; i++) {
    const [line, start, end, flag] = cells.slice(i * ROW, i * ROW + ROW);
    list.push({ line, start, end, flag, stop: Math.min(end, start + SHOWN) });
  }
  // One read for lines that sit close together in the file.
  const reads = [];
  for (const row of list) {
    const last = reads[reads.length - 1];
    if (last && row.stop - last.start < 1 << 20 && row.start - last.stop < 65536) {
      last.stop = row.stop;
      last.rows.push(row);
    } else {
      reads.push({ start: row.start, stop: row.stop, rows: [row] });
    }
  }
  await Promise.all(reads.map(async (r) => {
    const bytes = new Uint8Array(await at.slice(r.start, r.stop).arrayBuffer());
    for (const row of r.rows) {
      row.text = text(bytes.subarray(row.start - r.start, row.stop - r.start), row.stop < row.end);
      row.more = row.end - row.stop;
    }
  }));
  return { from, rows: list };
}

/** Bytes as text, without a trailing carriage return or, if cut short, half a character. */
function text(bytes, cut) {
  let end = bytes.length;
  if (cut) {
    let i = end - 1;
    while (i > 0 && i > end - 4 && (bytes[i] & 0xc0) === 0x80) i--;
    const need = bytes[i] >= 0xf0 ? 4 : bytes[i] >= 0xe0 ? 3 : bytes[i] >= 0xc0 ? 2 : 1;
    if (i + need > end) end = i;
  } else if (bytes[end - 1] === 13) {
    end--;
  }
  return decoder.decode(bytes.subarray(0, end));
}

async function detail(row) {
  const stop = Math.min(row.end, row.start + DETAIL);
  const bytes = new Uint8Array(await file.slice(row.start, stop).arrayBuffer());
  const whole = text(bytes, stop < row.end);
  let pretty = null;
  if (stop === row.end && /^\s*\{[^]*\}\s*$/.test(whole)) {
    pretty = withBuffer(bytes.length, (p) => {
      put(bytes, p);
      const n = core.log_pretty(handle, p, bytes.length) >>> 0;
      return withBuffer(n, (q) => {
        core.log_pretty_copy(handle, q, n);
        return decoder.decode(new Uint8Array(core.memory.buffer, q, n).slice());
      });
    });
  }
  return { text: whole, pretty, more: row.end - stop };
}

const line = (n) => n < 0 ? null : { line: n, at: core.log_rank(handle, n), nth: core.log_hit_rank(handle, n) };

const ops = {
  start: (m) => { module = new WebAssembly.Module(m.wasm); },
  open: (m) => open(m.file),
  search: (m) => search(m),
  show: (m) => {
    levels = m.levels;
    onlyHits = m.onlyHits;
    return { ...show(), at: core.log_rank(handle, m.anchor) };
  },
  rows: (m) => rows(m.from, m.count),
  rail: (m) => withBuffer(m.size * 3, (p) => {
    core.log_rail(handle, p, m.size * 3);
    return new Uint8Array(core.memory.buffer, p, m.size * 3).slice();
  }),
  timeline: () => floats(4096, (p) => core.log_timeline(handle, p, 4096)),
  hit: (m) => line(core.log_next_hit(handle, m.line, m.back ? 1 : 0)),
  place: (m) => line(m.line),
  detail: (m) => detail(m.row),
};

onmessage = async ({ data }) => {
  const mine = data.file || file;
  try {
    const value = await ops[data.op](data);
    if (data.id) postMessage({ op: "reply", id: data.id, value });
  } catch (e) {
    // A read of a file that has since been replaced is of no interest.
    if (mine !== file) return;
    run++;
    const gone = e && (e.name === "NotReadableError" || e.name === "NotFoundError");
    postMessage({ op: "failed", why: gone ? "The file changed or moved while it was open" : String(e && e.message || e) });
  }
};

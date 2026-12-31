<div align="center">

<img src="docs/assets/log-view.svg" alt="log-view" width="320">

**Read log files that are too big for your editor.**

[Live demo](https://abhishekpcnair.github.io/log-view/) · [Get started](#get-started) · [Speed](#speed) · [Levels](#levels) · [Timestamps](#timestamps) · [Limits](#limits)

</div>

![A 520 MB log with a search result, errors over time and the scroll map](docs/assets/screenshot.png)

> [!WARNING]
> **log-view is early pre-alpha.** It is written in [Blood](https://github.com/anomalyco/blood), which is pre-alpha too and changes often. It searches plain text only and reads UTF-8 only. Check anything important with `grep`.

log-view opens a log file in a browser tab, finds its errors, and lets you search and filter it.

- **Nothing is uploaded.** The page is one HTML file, and its security policy allows no connections.
- **The file stays on disk.** It is read in slices. Memory holds an index of the lines, not their text.
- **Errors over time.** Click a bar in the timeline to go to its first error.
- **The scroll bar is a map.** It has one column each for errors, warnings and matches.
- **JSON is readable.** Click a line to see it in full, indented, with its values as logged.

## Get started

Needs Blood 0.0.28, Clang 16+, `wasm-ld` and Python 3.

```sh
./build.sh
```

Then open `dist/log-view.html`. To run the tests:

```sh
blood test
```

To make a large log, with the totals to expect:

```sh
python3 tools/genlog.py big.log 500
```

## Speed

A 520 MB log with 5,200,060 lines, opened from disk:

| Step | Median of 5, run 1 | Median of 5, run 2 |
|---|---|---|
| Index the file | 3.77 s | 4.90 s |
| Search it, any case, 68,359 matching lines | 1.80 s | 2.05 s |

Measured in headless Chrome 159 on Windows 11 with an Intel Core Ultra 7 165H, while other programs were using the processor. The spread is wide: see [`BENCHMARKS.md`](BENCHMARKS.md). You can scroll while the file is still being read. To measure your own machine, with Node 22+ and Chrome:

```sh
python3 tools/genlog.py big.log 520
node tools/bench_browser.mjs big.log
```

## Levels

| Level | Words |
|---|---|
| Error | `error`, `err`, `fatal`, `panic`, `critical`, `crit`, `severe`, `alert`, `emerg` |
| Warn | `warn`, `warning` |
| Info | `info`, `information`, `notice` |
| Debug | `debug`, `trace`, `verbose` |

The first level on a line counts. In JSON and logfmt that is the value of `level`, `lvl`, `loglevel` or `severity`, as a word or a number from 10 to 60. Elsewhere the word starts with a capital or is set apart, so `[error]` counts and `an error in here` does not. Kubernetes lines such as `E1231 10:00:00.000000` work too.

A stack-trace line takes the level of the line above it.

## Timestamps

| Format | Example |
|---|---|
| ISO 8601 | `2026-12-31T10:00:00.123` |
| Slashes | `2026/12/31 10:00:00` |
| Web server | `31/Dec/2026:10:00:00` |
| Epoch, in JSON | `"time":1798711200000` |

Times are shown as written. Zone offsets are ignored.

## Keys

| Key | Action |
|---|---|
| `/` | Search |
| `Enter`, `Shift+Enter` | Next and previous match |
| Arrows, `Page Up`, `Page Down`, `Home`, `End` | Move |
| `Alt` and click a level | Show that level alone |

## Limits

- No regular expressions. Ignoring case works for A to Z only.
- Matches are counted by line. Each search reads the whole file again.
- Level and timestamp must be in the first 512 bytes of a line. Without JSON, the timestamp must start in the first 64.
- The list shows the first 4 KB of a line, the detail pane the first 1 MB.
- The index must fit in WebAssembly memory, which ends at 4 GB. That limits the number of lines, not the size of the file.
- A file that changes while it is open must be opened again.

## Repository

| Directory | Contents |
|---|---|
| [`line.blood`](line.blood) | Level, timestamp and shape of one line |
| [`log.blood`](log.blood) | Line index, search, filters and scroll map |
| [`timeline.blood`](timeline.blood) | Errors over time |
| [`pretty.blood`](pretty.blood) | JSON indenting |
| [`wasm.blood`](wasm.blood) | WebAssembly exports |
| [`web/`](web/) | The page and its worker |
| [`tools/`](tools/) | Bundler, log generator and benchmark |

## Issues and license

Bug reports and ideas are welcome in issues. log-view is [MIT licensed](LICENSE). Not affiliated with Anomaly or the Blood project.

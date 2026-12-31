# Benchmarks

Written by `tools/bench_browser.mjs`: the built page in headless Chrome, opened from disk. Each time is the
median of 5 runs, with the fastest and slowest in brackets. The file is usually in the system's cache.
MB is 10^6 bytes.

| Date | File | Index | Search, any case | Machine |
|---|---|---|---|---|
| 2026-12-31 | 520 MB, 5,200,060 lines | 3.77 s (3.47 to 9.38) | 1.80 s (1.60 to 5.77), 68,359 lines | Intel(R) Core(TM) Ultra 7 165H, 63 GB, Windows_NT 10.0.26200, Chrome/159.0.8154.113 |
| 2026-12-31 | 520 MB, 5,200,060 lines | 4.90 s (3.66 to 10.86) | 2.05 s (1.76 to 5.40), 68,359 lines | Intel(R) Core(TM) Ultra 7 165H, 63 GB, Windows_NT 10.0.26200, Chrome/159.0.8154.113 |

Both runs of 2026-12-31 were taken while other programs were using the processor.

| Metric                                 | Asyar 0.1.3-4 | Raycast 2.18.1.0 |
| -------------------------------------- | ------------: | ---------------: |
| Hotkey → window visible (median of 15) |       19.1 ms |          26.0 ms |
| Hotkey → window visible (p95)          |       21.6 ms |          30.8 ms |
| Hotkey → window visible (p99)          |       25.3 ms |          38.7 ms |
| Keystroke → results painted (p50)      |           n/a |              n/a |
| Keystroke → results painted (p95)      |           n/a |              n/a |
| Cold start → usable                    |        750 ms |          1217 ms |
| Memory footprint, idle (all processes) |      524.5 MB |         383.8 MB |
| CPU while idle (30s average)           |        0.97 % |           3.28 % |
| CPU deep idle (60s, after 120s quiet)  |        0.26 % |           2.78 % |
| Memory deep idle                       |      701.7 MB |         651.2 MB |
| CPU ms/s (powermetrics, deep idle)     |          2.76 |            27.42 |
| Idle wakeups/s (deep idle)             |         19.67 |            62.61 |
| Idle disk write ops (60s)              |             0 |              267 |
| App size on disk                       |         68 MB |           282 MB |

<sub>Measured 2026-12-22 on a Apple M4 Max (36 GB RAM), macOS 27.3, each app
as installed, summoned by its own registered global hotkey, one at a time on a
quiet machine. Black-box measurement: synthetic hotkey press → launcher window
on screen. Reproduce with [`benchmarks/bench.sh`](benchmarks/README.md).</sub>

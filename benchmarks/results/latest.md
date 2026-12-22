# Benchmark run 2026-12-22

- Machine: Apple M4 Max, 36 GB RAM, macOS 27.3
- Asyar 0.1.3-4 (`/Applications/asyar.app`), hotkey `cmd+space`
- Raycast 2.18.1.0 (`/Applications/Raycast.app`), hotkey `cmd+space`
- 15 hotkey runs, 30s post-activity CPU window, 20s initial settle
- 60s deep-idle window after 120s quiet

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

## Raw output — Asyar 0.1.3-4

```
coldstart_ms=750
run=1 ms=18.7
run=2 ms=19.6
run=3 ms=20.1
run=4 ms=18.4
run=5 ms=19.1
run=6 ms=17.2
run=7 ms=20.5
run=8 ms=20.5
run=9 ms=17.7
run=10 ms=16.4
run=11 ms=21.6
run=12 ms=21.1
run=13 ms=15.8
run=14 ms=25.3
run=15 ms=16.8
median_ms=19.1
p95_ms=21.6
min_ms=15.8
p99_ms=25.3
samples_ms=18.7,19.6,20.1,18.4,19.1,17.2,20.5,20.5,17.7,16.4,21.6,21.1,15.8,25.3,16.8
process pid=25097 mb=209.5 name=asyar
process pid=25100 mb=2.4 name=SetStoreUpdateService
process pid=25101 mb=21.1 name=com.apple.WebKit.GPU
process pid=25102 mb=160.7 name=com.apple.WebKit.WebContent
process pid=25103 mb=6.2 name=com.apple.WebKit.Networking
process pid=25104 mb=57.5 name=com.apple.WebKit.WebContent
process pid=25105 mb=18.6 name=com.apple.WebKit.WebContent
process pid=25106 mb=14.6 name=com.apple.WebKit.WebContent
process pid=25107 mb=15.9 name=com.apple.WebKit.WebContent
process pid=25109 mb=5.3 name=com.apple.audio.SandboxHelper
process pid=25123 mb=12.7 name=com.apple.SafariPlatformSupport.Helper
process_count=11
total_mb=524.5
cpu_pct=0.97
cpu_pct_deep=0.26
run=1 ms=timeout
run=2 ms=timeout
run=3 ms=timeout
run=4 ms=timeout
run=5 ms=timeout
run=6 ms=timeout
run=7 ms=timeout
run=8 ms=timeout
run=9 ms=timeout
run=10 ms=timeout
process pid=25097 mb=136.4 name=asyar
process pid=25100 mb=2.2 name=SetStoreUpdateService
process pid=25101 mb=226.9 name=com.apple.WebKit.GPU
process pid=25102 mb=204.2 name=com.apple.WebKit.WebContent
process pid=25103 mb=6.2 name=com.apple.WebKit.Networking
process pid=25104 mb=58.8 name=com.apple.WebKit.WebContent
process pid=25105 mb=18.6 name=com.apple.WebKit.WebContent
process pid=25106 mb=14.6 name=com.apple.WebKit.WebContent
process pid=25107 mb=15.9 name=com.apple.WebKit.WebContent
process pid=25109 mb=5.3 name=com.apple.audio.SandboxHelper
process pid=25123 mb=12.6 name=com.apple.SafariPlatformSupport.Helper
process_count=11
total_mb_deep=701.7
size_mb=68
```

## Raw output — Raycast 2.18.1.0

```
coldstart_ms=1217
run=1 ms=30.8
run=2 ms=26.9
run=3 ms=30.5
run=4 ms=38.7
run=5 ms=24.9
run=6 ms=24.2
run=7 ms=24.6
run=8 ms=29.4
run=9 ms=24.9
run=10 ms=22.3
run=11 ms=29.7
run=12 ms=26.0
run=13 ms=25.8
run=14 ms=24.4
run=15 ms=30.7
median_ms=26.0
p95_ms=30.8
min_ms=22.3
p99_ms=38.7
samples_ms=30.8,26.9,30.5,38.7,24.9,24.2,24.6,29.4,24.9,22.3,29.7,26.0,25.8,24.4,30.7
process pid=25694 mb=35.0 name=Raycast
process pid=25698 mb=2.4 name=SetStoreUpdateService
process pid=25699 mb=18.6 name=com.apple.WebKit.GPU
process pid=25700 mb=150.7 name=com.apple.WebKit.WebContent
process pid=25701 mb=7.1 name=com.apple.WebKit.Networking
process pid=25702 mb=130.8 name=node
process pid=25703 mb=5.3 name=com.apple.audio.SandboxHelper
process pid=25715 mb=5.8 name=com.raycast.macos.Accessibility
process pid=25724 mb=6.6 name=com.raycast.macos.Pasteboard
process pid=25728 mb=4.1 name=perl
process pid=25740 mb=17.3 name=com.apple.WebKit.WebContent
process_count=11
total_mb=383.8
cpu_pct=3.28
cpu_pct_deep=2.78
run=1 ms=timeout
run=2 ms=timeout
run=3 ms=timeout
run=4 ms=timeout
run=5 ms=timeout
run=6 ms=timeout
run=7 ms=timeout
run=8 ms=timeout
run=9 ms=timeout
run=10 ms=timeout
process pid=25694 mb=35.0 name=Raycast
process pid=25698 mb=2.4 name=SetStoreUpdateService
process pid=25699 mb=220.0 name=com.apple.WebKit.GPU
process pid=25700 mb=185.9 name=com.apple.WebKit.WebContent
process pid=25701 mb=7.1 name=com.apple.WebKit.Networking
process pid=25702 mb=161.7 name=node
process pid=25703 mb=5.3 name=com.apple.audio.SandboxHelper
process pid=25715 mb=5.8 name=com.raycast.macos.Accessibility
process pid=25724 mb=6.6 name=com.raycast.macos.Pasteboard
process pid=25728 mb=4.1 name=perl
process pid=25740 mb=17.4 name=com.apple.WebKit.WebContent
process_count=11
total_mb_deep=651.2
size_mb=282
```

# Coordination benchmarks

Synthetic data, no model calls. The tables below were measured on 26 December 2026 (Linux x64, Node 24.24.0); a second run on 27 December 2026 with everything combined is given where it differs. One machine, so compare the shape, not the milliseconds.

## Reproduce

```sh
node bench/coordination.js   # scheduling, latency and context size
node bench/load.js           # 1 to 1,000 simulated agents on one board; add kill to stop a process halfway
node bench/match.js          # how often match_agents suggests the best agent
node bench/calls.js          # MCP calls on a large board, with a write before each one
node --test test/schedule.test.js test/resume.test.js test/duplicates.test.js test/store-contention.test.js
```

The benchmarks use their own temporary folder and remove only that. Record the commit, the machine and the Node version with your results.

## Query latency in milliseconds

One untimed warm-up, 100 serial measurements per row, nearest-rank percentiles. CPU is cumulative process user plus system time in ms for those samples. RSS is a post-run process snapshot in MiB, not peak or incremental memory. JSON sizes are bytes on disk for the main file only. Each fourth task starts a chain of four. No competing writers.

| Path | Tasks | p50 | p95 | p99 | CPU | RSS | JSON |
|---|---:|---:|---:|---:|---:|---:|---:|
| Store.nextTask preview | 100 | 0.756 | 1.132 | 1.201 | 93.666 | 54 | 92603 |
| Store.nextTask preview | 1000 | 8.135 | 20.427 | 51.589 | 1025.964 | 123 | 922853 |
| Store.nextTask preview | 10000 | 80.102 | 112.739 | 164.763 | 8789.997 | 395 | 9241103 |
| Memory wave | 100 | 0.111 | 0.291 | 0.385 | 19.518 | 53 | — |
| Memory wave | 1000 | 0.794 | 1.521 | 1.648 | 143.334 | 63 | — |
| Memory wave | 10000 | 8.740 | 16.508 | 25.516 | 1062.844 | 222 | — |
| Memory wave | 100000 | 202.533 | 264.058 | 297.932 | 25285.726 | 501 | — |

A memory wave builds one index and ready list, then slices that list for 1, 5, 10, 25, 50, 100, 250 and 1000 simulated slots. It checks unique selected IDs. It omits process contention, IO, file checks, skills and writes. The separate claim test releases five real child processes from a barrier and asserts one lease for one root. No 1000-writer guarantee. The store missed the 100 ms p95 target at 10000 tasks. The second run (Node 22.24.0, 2 cores) missed it as well: p50 100 ms, p95 126 ms at 10000 tasks, 16 ms p95 at 1000. Persistent 100000-task latency, crash durability, dashboard latency, integration throughput and lost-update rates remain unmeasured.

## Paired experiment and counterexample

HalluciForge 0.5.0 hf_capture and hf_plan recorded the hypothesis that ranking by remaining depth reduces makespan. Test rule: FIFO ticks minus depth ticks at least one. Two simulated workers, two independent tasks followed in input order by a chain of three. No preemption. The simulator recomputes the scheduler order on each tick.

| Durations in input order | FIFO | Depth | Difference | hf_record and hf_assess result per case |
|---|---:|---:|---:|---|
| 1,1,1,1,1 | 4 | 3 | +1 | support_reported |
| 1,10,1,1,1 | 10 | 11 | -1 | counterevidence_reported |

Both assessments returned verified=false. The supplied observations contradict a general speedup. Chain length is a count. A worker occupied by independent long work may benefit from starting earlier. Keep explicit priorities authoritative.

## Context bytes

Serialized Store.getContext versus Store.resumePacket on a fixture with one open criterion. With no comments: 829 vs 580 bytes. With 20 repetitive discussion comments: 39448 vs 581 bytes. Full context includes comments both on the task and in recentComments. The packet omits them. Inspect the original if they carry decisions. No claim about tokens, cost or equivalent decision quality follows from these byte counts.

## MCP calls on a large board

One MCP call used to parse the workspace file up to six times. Readers now share one parsed copy until the file changes. `node bench/calls.js`, 40 calls per row, another process writes before every call (the worst case), Linux x64, Node 22.24.0, 2 cores, p50 / p95 in ms. Of the runs we made, this is a typical one.

| Call | 1,000 tasks before | after | 10,000 tasks before | after |
|---|---:|---:|---:|---:|
| `next_task` | 21 / 31 | 10 / 16 | 186 / 285 | 99 / 149 |
| `get_context` | 21 / 25 | 4 / 6 | 156 / 215 | 40 / 59 |
| `list_tasks ready` | 9 / 13 | 10 / 14 | 92 / 124 | 109 / 135 |

`list_tasks` read the file once already, so it did not get faster. The target of 100 ms at p95 holds at 1,000 tasks and is still missed at 10,000 for `next_task` and `list_tasks`; what remains is parsing the JSON file itself. Archiving finished tasks (`agenthaven policy archiveDays=30`) keeps a board small.

## Duplicate work

`find_duplicates` on the titles of all 249 pull requests of this repository (bots excluded, titles only): 10 pairs reported. Judged by hand, 8 were the same work, 1 a CLI fix and its API twin, 1 a false alarm (#130 and #132, two different providers in otherwise equal titles). Missed, among others: #145 and #208, the same rule in other words. The number of missed pairs was not counted, so no recall is claimed. On 5,000 generated tasks all pairs took 395 ms and one task 9 ms.

Six processes that add the same task at once with `unique`: added once, five refused.

## Suggesting an agent

`node bench/match.js`: three simulated agents whose work is accepted at once 85%, 65% and 50% of the time, 200 boards per row. Guessing would be right on 33%.

| Results per agent | Best agent suggested |
|---:|---:|
| 2 | 35% |
| 5 | 63% |
| 10 | 81% |
| 20 | 92% |

With few results the suggestion is a guess, and the answer says so. Real agents were not measured.

## Many agents on one board

`node bench/load.js`: simulated agents take a task, report progress and finish it until the board is empty. They are spread over real processes that compete for one workspace file; within a process they take turns, so "1,000 agents" means 1,000 names over 8 processes. No model calls. Linux x64, Node 22.24.0, 2 cores, 27 December 2026, one run per row, ms as p50 / p95 / p99.

| Agents | Processes | Tasks | Tasks per second | Claim | Report progress | Finish |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 400 | 54 | 6 / 8 / 10 | 6 / 8 / 9 | 4 / 6 / 7 |
| 10 | 8 | 400 | 52 | 24 / 180 / 324 | 22 / 162 / 368 | 21 / 169 / 299 |
| 100 | 8 | 400 | 46 | 23 / 196 / 368 | 22 / 223 / 379 | 21 / 208 / 366 |
| 1,000 | 8 | 400 | 24 | 40 / 189 / 292 | 25 / 200 / 356 | 22 / 207 / 347 |
| 50 | 50 | 400 | 38 | 243 / 1408 / 2724 | 218 / 1279 / 1929 | 207 / 1233 / 1611 |
| 100 | 8 | 1,500 | 16 | 110 / 466 / 747 | 106 / 412 / 650 | 101 / 451 / 783 |

In every row: no task done twice, no task claimed twice, no lost update, no write refused. With one of 8 processes killed halfway (100 agents, 400 tasks) the others finished the rest, and the task the killed process held stayed claimed until its lease ends.

What this shows and what it does not: one board does about 50 tasks per second on this machine however many agents there are, because every change writes the whole file, one at a time. More processes only wait longer, and a larger board makes every write slower. Real agents spend minutes per task, so this is rarely the limit; a load generator reaches it at once. Not measured: network drives, Windows and macOS timings, days of running, 100,000 stored tasks.

Eight processes that each write 20 notes to one workspace: 160 saved, none lost, none refused (`test/store-contention.test.js`).

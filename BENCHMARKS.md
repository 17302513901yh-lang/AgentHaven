# Coordination benchmarks

Linux x64, Node 24.24.0, synthetic data, 26 December 2026. Local combination of base 4089af9 with PR #323 (83e3656) and PR #324 (1259daa). PR #325 was separately integrated for the final 378-test run. GitHub CI and release status must be checked separately.

## Reproduce

On a disposable checkout containing this document and both feature changes run `node bench/coordination.js`. If either change has yet to land, use a fresh temporary clone of the evidence branch and merge the missing PR heads there before running. Never run these merges on a user's working branch.

```sh
git clone --branch docs/coordination-evidence https://github.com/laaielichter/AgentHaven.git ah-benchmark
cd ah-benchmark
git fetch origin pull/323/head:route pull/324/head:resume
git merge --no-edit route
git merge --no-edit resume
node bench/coordination.js
node --test test/schedule.test.js test/resume.test.js
```

Record the fetched SHAs. Moving PR heads may change the result. The benchmark uses its own temporary data directory and removes only that directory. No model calls, installs or remote services are needed for measurement.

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

A memory wave builds one index and ready list, then slices that list for 1, 5, 10, 25, 50, 100, 250 and 1000 simulated slots. It checks unique selected IDs. It omits process contention, IO, file checks, skills and writes. The separate claim test releases five real child processes from a barrier and asserts one lease for one root. No 1000-writer guarantee. The store missed the 100 ms p95 target at 10000 tasks. Persistent 100000-task latency, crash durability, dashboard latency, integration throughput and lost-update rates remain unmeasured.

## Paired experiment and counterexample

HalluciForge 0.5.0 hf_capture and hf_plan recorded the hypothesis that ranking by remaining depth reduces makespan. Test rule: FIFO ticks minus depth ticks at least one. Two simulated workers, two independent tasks followed in input order by a chain of three. No preemption. The simulator recomputes the scheduler order on each tick.

| Durations in input order | FIFO | Depth | Difference | hf_record and hf_assess result per case |
|---|---:|---:|---:|---|
| 1,1,1,1,1 | 4 | 3 | +1 | support_reported |
| 1,10,1,1,1 | 10 | 11 | -1 | counterevidence_reported |

Both assessments returned verified=false. The supplied observations contradict a general speedup. Chain length is a count. A worker occupied by independent long work may benefit from starting earlier. Keep explicit priorities authoritative.

## Context bytes

Serialized Store.getContext versus Store.resumePacket on a fixture with one open criterion. With no comments: 829 vs 580 bytes. With 20 repetitive discussion comments: 39448 vs 581 bytes. Full context includes comments both on the task and in recentComments. The packet omits them. Inspect the original if they carry decisions. No claim about tokens, cost or equivalent decision quality follows from these byte counts.

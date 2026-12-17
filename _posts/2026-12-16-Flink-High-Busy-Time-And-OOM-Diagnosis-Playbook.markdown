---
layout: post
title: "Flink Diagnosis Playbook: High Busy Time, Backpressure, and OOM — Step by Step"
description: "A practical, evidence-first playbook for diagnosing a Flink operator with high busyTimeMsPerSecond and for triaging Flink OOMs: the 1000 ms/s budget, bottleneck vs victim, CPU vs state/IO vs GC, heap vs off-heap vs managed memory, exact log strings to grep, and the order to check things in."
date: 2026-12-16 15:30:00 -0800
categories: [flink, system-design]
tags: [flink, stream-processing, backpressure, busy-time, oom, rocksdb, memory, gc, observability, performance, debugging]
---

# Flink Diagnosis Playbook: High Busy Time, Backpressure, and OOM

Two production pages look almost identical on a dashboard and mean completely different things:

1. **An operator shows high Busy time** and latency is climbing.
2. **The job OOM'd**, half the operators show backpressure, and everything is red.

In both cases the backpressure is usually the *symptom*, not the cause. This post is the step-by-step I use to go from "everything is red" to "this subtask, this memory pool, this line in the log" — in order, without guessing.

It builds on the mental model from my earlier post on busy time: every subtask thread has a **1000 ms/s budget** that splits into exactly three states.

---

## 0. The one mental model you need first

Each parallel subtask runs its record-processing loop on a **single mailbox thread**. One thread can only do one thing at an instant, so every wall-clock second partitions cleanly:

```text
busyTimeMsPerSecond + idleTimeMsPerSecond + backPressuredTimeMsPerSecond ≈ 1000 ms/s
```

| State | What the thread is actually doing |
|---|---|
| **Busy** | Actively executing work: your `processElement` / `map` code, timers, serialization/deserialization, **or state-backend I/O** (RocksDB reads/writes), **or a synchronous external call** (writing to a database, an RPC). |
| **Idle** | Waiting for input. Upstream hasn't sent records; the subtask finished faster than data arrived. |
| **Backpressured** | Blocked trying to **emit** an output record because downstream network buffers are full and no credits are available. |

Three consequences that prevent most misdiagnosis:

- **Busy ≠ CPU.** A thread blocked inside a RocksDB read or a slow database write is still *occupied* — it cannot process the next record — so that time counts as **Busy**, not Idle. "Busy" means "the thread is taken," not "the CPU is hot."
- **Backpressured is specifically about emitting downstream.** Waiting on RocksDB or a database is not backpressure. Backpressure is only "I have output and nowhere to put it."
- **The bottleneck does not show backpressure on itself.** The slow operator shows ~1000 ms/s Busy and ~0 Backpressured. The operators *upstream* of it show high Backpressured. Operators *downstream* show high Idle (starved).

> **Golden rule:** follow the backpressure arrow **downstream** until you find the last operator in the chain: high Busy, ~0 Backpressured. That operator is the bottleneck. Everyone upstream of it is a victim.

### Worked example: the slow database writer

An operator writes to a database that cannot keep up.

- The **writer** shows high **Busy** (its thread is stuck inside the write call).
- The operator **before** the writer shows high **Backpressured** (its output buffers fill because the writer isn't draining input).
- The operator **after** the writer shows high **Idle** (starved).

If you "fix" the backpressured operator, you fix nothing. The writer is the problem.

---

## Part 1 — Operator showing high Busy time: the diagnosis steps

### Step 1. Confirm it is real, and check max — not average

Always look at **`max(busyTimeMsPerSecond)` across subtasks**, never just the average.

One hot key can pin subtask #7 at 1000 ms/s Busy and backpressure the entire upstream pipeline, while the average across 64 subtasks looks like a harmless 180 ms/s. That is **key skew**, and no amount of "scale the operator" fixes a single hot key — you have to fix the key distribution (salting, two-phase aggregation, a better key) or accept that one subtask is the ceiling.

Ask, in order:

1. Is **one** subtask hot and the rest cool? → skew / hot key / one bad TaskManager.
2. Are **all** subtasks of this operator uniformly hot? → the operator itself is undersized or doing expensive work.
3. Did busy time jump at a specific time? → correlate with a deploy, a traffic change, a checkpoint, a downstream incident, or state growth crossing a threshold (for example, RocksDB moving from cache hits to disk reads).

Also check the neighbors to confirm the bottleneck shape:

- Upstream: high Backpressured, low/moderate Busy. ✔ victim
- This operator: high Busy, ~0 Backpressured. ✔ bottleneck
- Downstream: low Busy, high Idle. ✔ starved

If instead this operator shows high Busy **and** high Backpressured, the real bottleneck is further downstream — keep walking.

### Step 2. Split Busy into: CPU work vs waiting on state/IO vs GC

Busy time tells you the thread is taken. It does not tell you *by what*. There are three usual suspects, and each has a different fix.

#### 2a. Is the CPU actually hot?

Cross-check busy time against CPU utilization of that TaskManager / container.

- **Busy high + CPU hot** → the thread is really computing. Look at your code: expensive UDF logic, heavy serialization, regex, JSON parsing, large state objects being (de)serialized per record, timer storms.
- **Busy high + CPU low** → the thread is *waiting* on something while counted as busy: state I/O, an external call, or lock contention. Go to 2b.

A thread dump (or async-profiler flame graph) of the hot subtask's mailbox thread settles this in one look: the top frames are either your processing code (CPU), RocksDB/native calls (state), socket/DB client code (external IO), or lock/GC frames.

#### 2b. Is it waiting on state (RocksDB) or external IO?

"State" in a RocksDB state backend means reads and writes against RocksDB. Most of RocksDB lives **on disk** (SST files), with in-memory pieces on top: **memtables** (write buffer), **block cache**, index/filter blocks, and metadata. A state access that misses cache becomes disk I/O, and the mailbox thread sits inside that call — counted as Busy.

Check:

- **RocksDB metrics** (Flink exposes them per subtask/operator when enabled): read/write latency, cache hit ratio, compaction pending bytes, number of L0 files, stall conditions. Rising read latency + falling cache hit ratio + growing state = state I/O is eating the thread.
- **Host / container I/O wait**: how much time the machine spends waiting on disk. High iowait + high Busy + low CPU is the classic "busy but waiting on disk" signature.
- **External systems**: if the operator (especially a sink) makes synchronous calls, check that system's latency and throttling first. A throttled database or Kafka cluster shows up inside the sink's Busy time.
- **Checkpoint pressure**: long checkpoint alignment or synchronous state snapshot work can steal mailbox time in bursts. Correlate busy spikes with checkpoint timestamps.

#### 2c. Is GC stealing the budget?

Garbage-collection pauses stop the mailbox thread. A GC pause that lands while the thread is processing inflates the wall-clock time of that processing — so GC pressure shows up as Busy time that is not doing useful record work, plus latency spikes.

Check:

- GC time / pause metrics for the TaskManager JVM, and GC logs around the busy spikes.
- Heap occupancy after GC trending up = a leak or undersized heap; frequent young GC with flat old-gen = allocation churn (often serialization or large intermediate objects).

If GC is the thief, the fix is allocation reduction or heap/GC tuning — not more parallelism. Adding parallelism to a GC-bound job can make it worse (more subtasks per TaskManager, more heap pressure).

### Step 3. Check the shape of the work, not just the operator

Before scaling anything, verify the operator is doing the work you think it is:

- **Records in vs records out per subtask.** A subtask receiving 10× the records of its siblings is skew, full stop.
- **Key distribution.** Top keys by volume. One celebrity key / one tenant / one device ID is the most common cause of a single pinned subtask.
- **Timers and windows.** A window firing or a timer storm can make busy time spike periodically — check whether spikes align with window boundaries or watermark advances.
- **State size per subtask.** One subtask with far more state than siblings will have worse cache behavior and slower checkpoints even at the same record rate.

### Step 4. Only now choose a fix — matched to the cause

| Cause found | Fix that matches | Fix that does not help |
|---|---|---|
| Uniform CPU-bound operator | Increase parallelism; optimize hot code/serialization | Bigger heap |
| Hot key / skew | Re-key, salt, two-phase aggregation, split the hot key | More parallelism (the hot subtask stays hot) |
| RocksDB state I/O | More managed memory for cache, tune block cache / write buffer, reduce state size or TTL state, faster disk, check compaction debt | More CPU |
| Slow external sink/DB | Async I/O, batching, fix/throttle the downstream, backoff | More parallelism into the same throttled system |
| GC pressure | Reduce allocation, heap/GC tuning, fewer subtasks per TaskManager | More parallelism per TaskManager |

### Step 5. Verify with the same metrics you diagnosed with

After the change, the bottleneck operator's max busy time should drop below roughly **650–700 ms/s at peak** (leaving burst headroom), upstream backpressured time should fall to ~0, and downstream idle should normalize. If busy time just moved to the next operator, you found the next bottleneck — repeat from Step 1. That is normal; pipelines have a queue of bottlenecks, and you remove them one at a time.

---

## Part 2 — The job OOM'd: the diagnosis steps

When a job OOMs, many operators show backpressure at once. That backpressure is a **symptom**: a TaskManager died or froze, its subtasks stopped draining, and everything upstream backed up. Do not start from the backpressure. Start from the death.

### Step 1. Find the exact OOM — read the logs first

The single most important question: **which memory pool ran out?** "OOM" is at least five different failures, and the log line tells you which one you have. Grep the TaskManager (and JobManager) logs for:

```bash
grep -E "OutOfMemoryError|Java heap space|GC overhead limit exceeded|Metaspace|Direct buffer memory|unable to create native thread|Out of memory|OOMKilled|exit code 137|Cannot allocate memory|std::bad_alloc|rocksdb" taskmanager.log
```

| Log string | Pool that ran out | Where to look next |
|---|---|---|
| `java.lang.OutOfMemoryError: Java heap space` | **JVM heap** — operator objects, buffers, state objects held on-heap, leaks | Heap dump / heap histogram; which operator allocates or retains |
| `GC overhead limit exceeded` | Heap, effectively — GC running constantly, reclaiming almost nothing | Same as heap; usually a leak or a working set larger than heap |
| `java.lang.OutOfMemoryError: Metaspace` | Class metadata (off-heap) | Classloader leak, dynamic codegen, too many generated classes |
| `java.lang.OutOfMemoryError: Direct buffer memory` | **Off-heap direct buffers** — network/serialization buffers | Network buffer config, parallelism × buffers, a direct-buffer leak |
| `java.lang.OutOfMemoryError: unable to create native thread` | Thread stacks / OS thread limit | Thread leak, runaway executors |
| Container killed, **exit code 137**, `OOMKilled` in Kubernetes events, **no Java OOM in the log** | **Container memory limit (cgroup)** — total process RSS exceeded the limit | Off-heap + heap + native (RocksDB) together; see Step 3 |
| Native allocation failure / `std::bad_alloc` / RocksDB errors | **Native (off-heap) memory** — RocksDB memtables, block cache, compaction | Managed memory sizing, RocksDB memory config |

Key distinction: **a Java `OutOfMemoryError` means the JVM caught it and told you which pool. `OOMKilled` / exit 137 with no Java error means the OS/container killed the process** because total resident memory exceeded the container limit. Those need different fixes.

### Step 2. Identify which TaskManager and which subtask died first

- Find the **first** failure in time, not the loudest. Everything after the first death is cascade.
- Note which operator/subtask was on that TaskManager. Then compare that subtask against its siblings: state size, records processed, busy time before death.
- One subtask with far larger state or far more records than siblings points back to **skew** — the same hot key that pins busy time can also grow one subtask's state until it OOMs.

### Step 3. Know the memory pools — heap vs off-heap vs managed

A Flink TaskManager process is not one memory pool. It is several, and each has its own limit and its own failure mode:

| Pool | What lives there | Typical failure |
|---|---|---|
| **JVM heap** | Operator objects, user code allocations, on-heap state (HeapStateBackend), serialization buffers | `Java heap space`, GC overhead |
| **Managed memory** (off-heap, Flink-managed) | RocksDB memtables + block cache (when using the RocksDB state backend with managed memory), batch operators' sorting/hashing | RocksDB pressure, stalls, native allocation failure |
| **Network buffers** (off-heap direct) | InputGate / ResultPartition buffers for credit-based flow control | `Direct buffer memory` |
| **Metaspace / code cache** (off-heap) | Class metadata, JIT-compiled code | `Metaspace` |
| **Thread stacks, JVM overhead, native libraries** | One stack per thread, RocksDB native code, jemalloc/glibc arenas | Contributes to RSS; container OOMKill |
| **Container limit (cgroup)** | The sum of *all* of the above as resident memory (RSS) | `OOMKilled`, exit 137 |

Two traps live here:

1. **"RocksDB is on disk, so it can't OOM us."** Mostly true for the SST files — but memtables, block cache, index/filter blocks, and compaction buffers are **in memory**. As state grows, those in-memory pieces grow or thrash. And if RocksDB memory is not bounded by managed memory, native allocations can push total RSS past the container limit even while the Java heap looks perfectly healthy.
2. **"The heap graph looks fine, so memory is fine."** The heap is only one pool. Off-heap (direct buffers, managed memory, native allocator retention) does not show on a heap graph. For container OOMKills, watch **process RSS vs container limit**, not heap.

Allocator note: with **glibc malloc**, freed native memory is often retained in arenas and RSS stays at its high-water mark instead of returning to the OS. **jemalloc** with decay settings returns memory more aggressively. If RSS never comes down after a spike and the container limit is tight, allocator retention is a real suspect — verify which allocator is actually loaded in the pod rather than assuming.

### Step 4. Check state size per operator / per subtask

State size is tracked **per subtask** (per parallel instance of an operator), which is exactly what you want: it lets you see one instance with huge state while siblings stay small.

Check, in order:

1. **State size per subtask** for the operator on the dead TaskManager. Is one subtask an outlier? → skew.
2. **State growth over time.** Steady unbounded growth = missing TTL / state cleanup, an ever-growing key space, or a join/aggregation retaining everything. A sudden jump = a traffic or key-distribution change.
3. **Checkpoint size and duration trend.** Growing checkpoints confirm state growth and also warn you that recovery will be slow.
4. **RocksDB internals** if available: memtable size, block cache usage/hit ratio, L0 file count, pending compaction bytes. Compaction debt (many L0 files, high pending bytes) means reads get slower and memory/disk pressure rises together.

### Step 5. Match the fix to the pool that actually ran out

| Pool that ran out | Fixes that match |
|---|---|
| Java heap | Fix the leak/retention, reduce per-record allocation, move state to RocksDB backend, increase heap (and container limit together) |
| Managed memory / RocksDB native | Increase managed memory fraction, bound RocksDB memory, add state TTL, reduce state size, fix skew |
| Direct buffers | Rebalance network buffer memory vs parallelism; check for buffer leaks |
| Metaspace | Fix classloader leak; cap/raise metaspace deliberately |
| Container OOMKill (RSS > limit) | Raise container limit **or** shrink the sum: heap + managed + network + overhead must fit with headroom; check allocator retention (jemalloc) |
| One subtask only (skew) | Fix key distribution; more memory only delays the next OOM |

Raising memory without identifying the pool is how you get the same page next week, slightly later.

### Step 6. Verify recovery, then watch the trend that killed you

After restart from checkpoint/savepoint, confirm: the previously-dying subtask's state size and busy time, process RSS vs container limit, GC behavior, and checkpoint duration. Then put an alert on the *leading* indicator you found — state size per subtask, RSS headroom, or max busy time — not just on "job failed." OOMs are almost always visible as a trend hours before they are visible as a crash.

---

## Part 3 — Backlog, backpressure, state growth, and why OOM is a symptom

This is the chain that connects Parts 1 and 2, and it is worth stating carefully because the words get mixed up:

- **Backpressure is a signal / condition**: a downstream operator cannot drain input as fast as upstream produces it, so credits dry up and upstream threads block trying to emit. The upstream operator shows Backpressured time.
- **Backlog is the pile**: records waiting to be processed. Depending on where they wait, that pile lives in network buffers, in the source (for example, Kafka consumer lag), or further upstream — not automatically in RocksDB.

### Does a backlog automatically grow RocksDB state?

**No.** This is the subtle point. A backpressured operator is *not receiving* records at full rate — that is the whole point of backpressure — so its state does not grow just because a backlog exists upstream.

State grows only when the operator's logic **stores something per record, per key, or per window** as records are actually processed: an aggregation accumulating per key, a join retaining both sides, a window holding elements until it fires, a `MapState` with no TTL and an ever-growing key space. So:

- Backlog upstream + stateful operator that retains per key → as records eventually flow through, state grows; if retention is unbounded, memory pressure follows.
- Backlog upstream + stateless operator (map/filter) → no state growth at all; the backlog is just lag.
- State growing with **no** backlog → look for missing TTL/cleanup or key-space growth, not backpressure.

So the correct chain is: *slow operator → backpressure signal → backlog pile upstream → (only if the logic retains) state growth → memory pressure → possibly OOM.* Each arrow needs its own evidence; do not assume the whole chain from one red metric.

### OOM is the alarm, not the cause

An OOM — Java heap, direct buffers, managed/native memory, or a container OOMKill — is the **symptom** that a memory pool was exhausted. The **cause** is whatever made that pool grow or made it too small: unbounded state, a hot key concentrating state on one subtask, a leak, allocation churn, allocator retention, or a container limit smaller than heap + managed + network + overhead.

The **stack trace** is necessary but not sufficient. It tells you:

- **Which pool** ran out (heap vs direct buffer vs metaspace vs native/container), and
- **Where** the allocation that failed was attempted.

It does **not** tell you why the pool filled up. The allocation that throws is often innocent — it just happened to be the one that arrived after the pool was already full. To find the cause you still need the trend evidence from Part 2: state size per subtask over time, RSS vs container limit, GC behavior, key distribution, and what changed before the first death.

> Treat the OOM stack trace as the starting point of the investigation, not the conclusion. "It OOM'd in operator X" is a location, not a root cause.

---

## Quick-reference cheat sheets

### High busy time — 60-second version

1. `max(busy)` across subtasks, not average. One hot subtask = skew.
2. Confirm bottleneck shape: upstream Backpressured, this op Busy ~1000 / Backpressured ~0, downstream Idle.
3. CPU hot? → code/serialization. CPU low? → state I/O, external IO, or GC.
4. Check RocksDB latency/cache, host iowait, sink latency, GC pauses, checkpoint timing.
5. Fix matched to cause; verify max busy < ~650–700 ms/s at peak and upstream backpressure → 0.

### OOM — 60-second version

1. Grep logs: `OutOfMemoryError`, `Java heap space`, `Direct buffer memory`, `Metaspace`, exit **137 / OOMKilled**. Name the pool.
2. First death in time; which TaskManager, which subtask; compare against siblings.
3. Heap vs managed (RocksDB) vs direct buffers vs container RSS — check the pool that actually ran out.
4. State size per subtask + growth trend + checkpoint size trend.
5. Fix matched to pool; alert on the leading trend, not just the crash.

### The three sentences to remember

- **Busy means the thread is taken, not that the CPU is hot.** Waiting on RocksDB or a database counts as Busy.
- **Backpressure points upstream; the cause is downstream.** Follow it to the operator with high Busy and zero Backpressured.
- **"OOM" is not one failure.** Name the memory pool from the log line before changing any setting.

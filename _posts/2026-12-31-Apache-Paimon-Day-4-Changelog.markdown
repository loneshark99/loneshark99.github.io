---
layout: post
title: "Apache Paimon, Day 4: Changelog — Who Supplies the Old Row?"
description: "Day 4 of a 10-day Apache Paimon series: +I/-U/+U/-D rowkinds, complete vs incomplete changelog, the four changelog producers (none/input/lookup/full-compaction) traced on order 1001, and consuming Paimon as a Flink streaming source with scan.mode and consumer-id."
date: 2026-12-31 08:25:00 -0800
categories: [flink, system-design]
tags: [paimon, flink, changelog, lakehouse, streaming, interview]
series: paimon
series_day: 4
---

This is Day 4 of a 10-day series on Apache Paimon. Day 3 ended with a footnote: the merge engine decides the one logical row, but a streaming reader downstream does not consume logical rows — it consumes *changes*. Today is that footnote, and it is where Paimon designs quietly go wrong: correct batch numbers, broken downstream stream.

> **Working code:** the Flink SQL example for this post is in [Blog-Demo-Apps/paimon/day-04-changelog](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-04-changelog) — `changelog.sql` plus a README with setup, expected output, and practice. Verified against Apache Paimon **2.1.1** (latest release, 2026-11-25; docs checked 2026-12-31). Paimon is Java/Flink/Spark plus PyPaimon; there is **no official C#/.NET client**, so the examples in this series are Flink SQL. The example is docs-checked, not run-tested in the environment that published this post (no Java/Flink there) — run it and compare against the expected output.

Today's question:

> **Order `1001` changes from `PAID 49.99` to `SHIPPED 54.99`. Downstream keeps a running `SUM(amount)`. Who tells it the old value was 49.99 — and what does that cost?**

## The concept, as a model answer

Here is the answer I want to be able to give cold:

> A change to a primary-key table is one of four rowkinds: **`+I`** insert, **`-U`** update-before (the old row), **`+U`** update-after (the new row), **`-D`** delete. A **complete changelog** carries all of them, so a consumer can apply deltas without remembering anything. The catch: most writers only have the new row. Paimon's **`changelog-producer`** table option decides who reconstructs the missing old row. **`none`** (default) writes no changelog files — streaming readers see merged changes across snapshots and Flink's stateful **normalize** operator remembers every key to rebuild `-U`/`+U`. **`input`** double-writes the input as the changelog, correct only when the input already *is* a complete changelog (CDC). **`lookup`** point-looks-up the stored row before commit and generates `-U`/`+U` at write time. **`full-compaction`** diffs successive full compactions and emits the difference, trading latency for decoupling. Batch reads need none of this — they merge on read (Day 3). The producer is purely a streaming-consumption contract, and it is not free: Paimon's docs warn it can significantly reduce compaction performance, so do not enable it unless a consumer actually needs old values.

![Order 1001 upserted as CREATED, PAID, SHIPPED with no old row in the input: with changelog-producer none the reader sees only new values and Flink normalize must remember every key in state; with lookup Paimon fetches the old row before commit and writes a complete +I, -U/+U changelog downstream can apply directly]({{ '/assets/images/paimon/day-04-changelog.svg' | relative_url }})

If you know Kafka, hold this picture: a Kafka topic *is* a changelog, and offsets make replay trivial — but a compacted topic keeps only the latest value per key, which is exactly the incomplete-changelog problem. Paimon inverts it: the table keeps current state (like the compacted topic), and the changelog producer is how much of the un-compacted history you also pay to materialize, in files, next to the data. And if you know Flink's changelog modes: `+I/-U/+U/-D` are the same rowkinds Flink SQL uses internally. Paimon is speaking Flink's native language; the producer decides whether it can speak it completely.

## Trace order 1001, four producers

Same data as Days 1–3, written as three plain upserts. Note what the writer does *not* have: at `SHIPPED` time, nobody in this stream ever said "the old amount was 49.99."

```text
1001, 501, CREATED, 49.99
1001, 501, PAID,    49.99
1001, 501, SHIPPED, 54.99
```

### 1. `none` — merged changes, downstream remembers

```sql
CREATE TABLE orders_none (
    order_id BIGINT, customer_id BIGINT, status STRING, amount DECIMAL(12, 2),
    PRIMARY KEY (order_id) NOT ENFORCED
) WITH ('bucket' = '1');   -- changelog-producer defaults to 'none'
```

A streaming reader sees, across snapshots, that `1001` now has a new value and which keys were removed — but not the old values. For a consumer that overwrites by key (a database sink, a cache), that is plenty. For our `SUM(amount)`, seeing `+U 54.99` alone is useless: the delta is `54.99 - old`, and `old` is gone. Flink patches this with the normalize operator, which persists the last value of every key in state and synthesizes `-U`/`+U` pairs. That works, and it is exactly the RocksDB state you were trying to avoid by putting the table in Paimon — now duplicated in every consumer job. There is an escape hatch, `'scan.remove-normalize' = 'true'`, and the docs call it dangerous for a reason: remove normalize on an incomplete changelog feeding an aggregation and you get silently wrong sums. That config is a correctness assertion, not a performance knob.

Use it when: consumers overwrite by key, or there are no streaming consumers at all. This is the default because most tables are read in batch or by key.

### 2. `input` — trust the input, double-write it

```sql
'changelog-producer' = 'input'
```

The writer saves every input record into separate changelog files and hands them to readers as-is. Zero reconstruction cost, complete changelog — *if* the input was complete. This is the CDC case: Debezium-style input already carries before/after images, or a Flink stateful computation already emits `-U`/`+U`. Feed it plain upserts like our three rows and it faithfully double-writes an incomplete changelog: downstream gets `+I`-shaped records for updates and your sum adds 49.99, then 49.99, then 54.99. `input` does not check your claim; it believes it. The interview sentence: **`input` moves the completeness obligation upstream, it does not discharge it.**

Use it when: input is genuinely complete CDC and you want the cheapest complete changelog.

### 3. `lookup` — Paimon fetches the old row before commit

```sql
CREATE TABLE orders_changelog (
    order_id BIGINT, customer_id BIGINT, status STRING, amount DECIMAL(12, 2),
    PRIMARY KEY (order_id) NOT ENFORCED
) WITH (
    'bucket' = '1',
    'changelog-producer' = 'lookup'
);
```

Before committing a snapshot, the writer point-looks-up each incoming key in the bucket's existing data (cached in memory and on local disk; `lookup.cache-max-memory-size` defaults to 256 MB, `lookup.cache-file-retention` to 1 h) and generates the missing `-U`. The example reads the result back through the `$audit_log` system table, which exposes `rowkind`:

```sql
SELECT rowkind, order_id, customer_id, status, amount
FROM `orders_changelog$audit_log`;
-- +I, 1001, 501, CREATED, 49.99
-- -U, 1001, 501, CREATED, 49.99
-- +U, 1001, 501, PAID,    49.99
-- -U, 1001, 501, PAID,    49.99
-- +U, 1001, 501, SHIPPED, 54.99
```

Now `SUM(amount)` applies `-49.99 + 54.99 = +5.00` and needs no per-key state. This is also the producer Day 3 pointed at: with `partial-update` or `aggregation`, the input record is a patch/contribution, not the merged row, so only `lookup` (or `full-compaction`) can emit complete merged `-U`/`+U` rows. The costs are real: lookup cache memory/disk on writers, double-write of changelog files, and commit latency (the docs suggest raising `execution.checkpointing.max-concurrent-checkpoints` so lookup does not serialize checkpoints). `'changelog-producer.row-deduplicate' = 'true'` suppresses `-U`/`+U` pairs where the row did not actually change.

Use it when: input is upserts/patches, downstream needs complete changelog at minute-or-better freshness. This is the usual production answer.

### 4. `full-compaction` — diff two full compactions

```sql
'changelog-producer' = 'full-compaction',
'full-compaction.delta-commits' = '10'   -- full-compact every 10 delta commits
```

No per-record lookup. Each full compaction produces the complete merged state; Paimon diffs it against the previous full compaction and emits the difference as changelog. It works for any input, and writing is decoupled from changelog generation — but freshness is bounded by full-compaction frequency, and full compaction is the most expensive compaction there is (Day 7). The docs recommend `lookup` generally; `full-compaction` is for when lookup's resource cost is unacceptable and downstream tolerates latency measured in many minutes (the docs' example: 30 minutes).

Use it when: changelog consumers are latency-tolerant and you would rather pay in scheduled compaction than in writer-path lookup.

## Consuming it as a Flink source: scan mode and the offset question

Writing the changelog is half the contract; the reader's starting position is the other half.

```sql
SET 'execution.runtime-mode' = 'streaming';
-- Only new changes, no initial snapshot:
SELECT * FROM orders_changelog /*+ OPTIONS('scan.mode' = 'latest') */;
-- Default (latest-full): latest snapshot first, then follow changes.
```

`latest-full` is the bootstrap-then-follow pattern: emit the current table as `+I` rows, then stream changes. `latest` is follow-only. `from-snapshot` / `from-snapshot-full` start at a chosen snapshot id (streaming time travel), bounded by snapshot retention.

Position tracking is where your Kafka instincts need one adjustment. A Flink checkpoint stores the source's progress (which snapshot/splits it has consumed) for recovery, like offsets in state. On top of that, `'consumer-id'` makes Paimon record the next snapshot id for that named consumer in the table's filesystem metadata:

```sql
SELECT * FROM orders_changelog
  /*+ OPTIONS('scan.mode' = 'latest', 'consumer-id' = 'orders-sum-job') */;
```

That record does two jobs: a fresh start with the same `consumer-id` resumes where that consumer left off, and — critically — it protects those snapshots from expiration, so a lagging consumer does not find its position garbage-collected (Day 5 covers retention). `consumer.expiration-time` bounds how long an idle consumer's protection lasts, and `consumer.mode` chooses exactly-once vs at-least-once recording (the docs warn the two modes' Flink state is incompatible — switching means resetting, not resuming). The analogy to a Kafka consumer group + offset is good; the granularity is not: positions are snapshot ids, not per-record offsets, so replay re-reads at snapshot granularity and downstream must tolerate re-emitted changes after failure. Idempotent-by-key consumers shrug; `SUM` consumers need the checkpoint and the changelog to agree, which is what exactly-once mode is for.

## The decision, in one table

| Producer | Who supplies `-U` | Input must be | Freshness | You pay |
|---|---|---|---|---|
| `none` (default) | downstream normalize state | anything | snapshot | per-consumer key state |
| `input` | the input itself | complete changelog (CDC) | snapshot | double-write only |
| `lookup` | Paimon, point lookup pre-commit | upserts / patches / contributions | snapshot | lookup cache + double-write + commit latency |
| `full-compaction` | diff of full compactions | anything | compaction interval | full compactions, latency |

## Tradeoffs and gotchas

- **Batch correctness proves nothing about streaming.** Every producer gives identical batch `SELECT` results. The bug class here — wrong downstream sums — is invisible until a streaming consumer reads changes. Test the changelog (`$audit_log`), not just the state.
- **`input` on upsert input is the classic silent failure.** No error, plausible-looking output, sums that only grow. If nobody upstream emits `-U`/`-D`, `input` is wrong by construction.
- **Merge engine × producer is one design decision.** `partial-update`/`aggregation` + `none`/`input` cannot produce complete merged rows downstream (Day 3). Choose the pair together, before data lands.
- **Changelog files are storage and compaction load.** Short checkpoint intervals × many buckets = many small changelog files; `'changelog.precommit-compact' = 'true'` merges them pre-commit at the cost of extra operators. Retention of changelog/snapshots bounds how far back a consumer can resume.
- **Deletes need the same care as updates.** `-D` is part of a complete changelog; batch `SELECT` drops deletes, `$audit_log` shows them. A consumer that handles `+U` but not `-D`/`-U` is not consuming a changelog, it is consuming inserts with extra steps.

## Interview Q&A

**Q: What is a complete changelog, and why does Paimon need changelog producers?** A: A change stream carrying `+I`, `-U` (old row), `+U` (new row), and `-D`, so consumers can apply deltas statelessly. Writers usually only have new rows, so the old row must be reconstructed — by downstream normalize state (`none`), trusted from CDC input (`input`), looked up pre-commit (`lookup`), or diffed out of full compactions (`full-compaction`). The producer option picks who pays that reconstruction cost.

**Q: CDC from Postgres into Paimon, downstream Flink job maintains per-customer revenue. Producer?** A: If the CDC stream carries before/after images, `input` — cheapest complete changelog, no lookup. If it is upsert-only (after image only), `lookup`. Either way the revenue job consumes `-U`/`+U` pairs and needs no per-key state; give it a `consumer-id` so its snapshot position survives restarts and is protected from expiration.

**Q: Why not always use `lookup`?** A: It taxes the write path — point lookups with memory/disk cache, double-written changelog files, commit/checkpoint latency, reduced compaction performance. If consumers overwrite by key or read in batch, `none` is free and correct. Enable a producer when a named consumer needs old values, not by default.

**Q: How does a Paimon streaming reader resume after failure — where is the offset?** A: Flink checkpoints store source progress at snapshot granularity; a `consumer-id` additionally records the next snapshot id in table metadata and pins those snapshots against expiration. Replay is per-snapshot, not per-record like Kafka, so exactly-once consumer mode plus idempotent or checkpoint-consistent downstream logic matters.

## Practice (~30–45 min)

Use the [example](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-04-changelog):

1. Walk the six `$audit_log` rows keeping a running `SUM(amount)` for customer 501. Mark exactly which rows are impossible to apply correctly without the `-U`. Then redo it seeing only `+U` values — what sum do you get, and why does it only grow?
2. Switch the table to `'changelog-producer' = 'input'`, clean warehouse, re-run. What does `$audit_log` show now? State the precondition `input` assumes, in one sentence, and name an input source that satisfies it.
3. Run the commented streaming query (`scan.mode = 'latest'`, with `consumer-id`) in one session; insert a `DELIVERED` update from another. Restart the reader with the same `consumer-id`, then a fresh id with default `latest-full`. What does each emit first? Map this to Kafka consumer group + offset and name where the analogy breaks.
4. Day 3's partial-update wide table now feeds a streaming consumer that needs complete merged rows within a minute. Pick `lookup` or `full-compaction` and defend it on latency and cost. What flips your answer if 30-minute latency is fine?
5. A teammate sets `'scan.remove-normalize' = 'true'` on a `none` table feeding a `SUM` to save state. Construct the wrong-result scenario with order 1001's amounts, and say when removing normalize *is* legitimate.

Tomorrow, Day 5: snapshots, manifests, schema evolution, and time travel — what a snapshot actually pins, and why your consumer's position can expire.

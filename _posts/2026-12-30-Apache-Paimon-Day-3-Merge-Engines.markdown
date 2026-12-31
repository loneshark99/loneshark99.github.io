---
layout: post
title: "Apache Paimon, Day 3: Primary-Key Tables and Merge Engines"
description: "Day 3 of a 10-day Apache Paimon series: deduplicate, partial-update, aggregation, and first-row — the same order 1001 through all four merge engines, sequence.field for out-of-order updates, sequence groups, and the replay/null/delete gotchas that decide which engine you actually want."
date: 2026-12-30 08:25:00 -0800
categories: [flink, system-design]
tags: [paimon, flink, merge-engine, lakehouse, streaming, interview]
series: paimon
series_day: 3
---

This is Day 3 of a 10-day series on Apache Paimon. Day 2 left three physical versions of order `1001` sitting in sorted runs and promised someone collapses them into one logical row. Today: that someone, and the four rules it can follow.

> **Working code:** the Flink SQL example for this post is in [Blog-Demo-Apps/paimon/day-03-merge-engines](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-03-merge-engines) — `merge-engines.sql` plus a README with setup, expected output, and practice. Verified against Apache Paimon **2.1.1** (latest release, 2026-11-25; docs master checked 2026-12-30). Paimon is Java/Flink/Spark plus PyPaimon; there is **no official C#/.NET client**, so the examples in this series are Flink SQL. The example is docs-checked, not run-tested in the environment that published this post (no Java/Flink there) — run it and compare against the expected output.

Today's question:

> **A second record arrives for a key that already exists. What does it *mean* — a replacement, a patch, a contribution, or a duplicate to ignore?**

## The concept, as a model answer

Here is the answer I want to be able to give cold:

> A primary-key table guarantees one logical row per key, but "one row" is not a complete specification. The **`merge-engine`** table option defines how records with the same primary key combine into that row, and it is really a statement about what incoming records mean. **`deduplicate`** (the default) means *replacement*: keep the latest row. **`partial-update`** means *patch*: non-null fields overwrite, null fields keep the stored value, so independent streams can each own some columns. **`aggregation`** means *contribution*: each value field is combined by a configured function (`sum`, `max`, …). **`first-row`** means *duplicate*: keep the first row received and ignore the rest. The engine runs wherever versions meet — merge-on-read scans and compaction (Day 2) — so the choice is a storage-level contract every reader gets for free, not logic each Flink job re-implements.

![Same order 1001 versions CREATED, PAID, SHIPPED in one bucket: deduplicate keeps SHIPPED 54.99, partial-update assembles PAID with amount 54.99 and carrier UPS from null patches, aggregation sums items to 4 and maxes amount to 54.99, first-row keeps CREATED 49.99]({{ '/assets/images/paimon/day-03-merge-engines.svg' | relative_url }})

If you know Kafka compaction, hold that picture: a compacted topic keeps the latest value per key — that is exactly `deduplicate`, and only `deduplicate`. The other three engines are the part Kafka does not give you. In a Kafka + Flink design, partial column assembly, running aggregates, and first-wins dedup live in your job's state (RocksDB) and die with the job. In Paimon they live in the table format, so a Spark batch query and a Flink streaming reader see the same merged row. That is the design-review sentence: **the merge rule moved from job state into table storage.**

One setup note that applies to every engine below: Paimon's docs say to always set `table.exec.sink.upsert-materialize = 'NONE'` in Flink SQL, otherwise Flink's own upsert materialization can change what Paimon receives and produce strange behavior. The example sets it. Two engines are deciding merge semantics; make sure only one of them is Paimon.

## Trace the same order, four ways

Fix the data from Days 1–2. Order `1001` changes three times; today we also track a source `version`:

```text
1001, 501, CREATED, 49.99, version 1
1001, 501, PAID,    49.99, version 2
1001, 501, SHIPPED, 54.99, version 3
```

Same key, same bucket, same LSM mechanics every time. Only `'merge-engine'` changes — and the logical row changes with it.

### 1. `deduplicate` — replacement, and what "latest" means

```sql
CREATE TABLE orders_dedup (
    order_id BIGINT, customer_id BIGINT, status STRING,
    amount DECIMAL(12, 2), version BIGINT,
    PRIMARY KEY (order_id) NOT ENFORCED
) WITH (
    'bucket' = '1',
    'merge-engine' = 'deduplicate',   -- the default; spelled out here
    'sequence.field' = 'version'
);
```

Result: `1001, 501, SHIPPED, 54.99, 3`. A final `DELETE` (or update-before) record removes the row entirely, unless you configure `ignore-delete`.

The interesting part is ordering. By default Paimon orders records by internal sequence numbers — arrival order. Arrival order is a lie your source tells whenever retries, partitions, or a second producer reorder events: if `SHIPPED v3` lands before a late `PAID v2`, arrival-order dedup resurrects `PAID`. `'sequence.field' = 'version'` fixes the definition of latest: records merge in ascending sequence-field order, so the largest version wins regardless of arrival. The example inserts `SHIPPED` *before* the late `PAID` to prove it. Two caveats worth saying out loud in an interview: the sequence value should be non-null and genuinely express precedence (timestamps can tie, and ties fall back to arrival), and a sequence field changes *order*, not *meaning* — it does not turn aggregation into dedup.

Use it for: CDC replication, upsert sync, current-state tables. This is the default because most primary-key tables are exactly that.

### 2. `partial-update` — patch, null means "no opinion"

Now three systems own different columns of one wide row. Orders writes customer and status, payments revises the amount, shipping writes the carrier. Nobody has the whole row:

```sql
CREATE TABLE orders_wide (
    order_id BIGINT, customer_id BIGINT, status STRING,
    amount DECIMAL(12, 2), carrier STRING,
    PRIMARY KEY (order_id) NOT ENFORCED
) WITH ('bucket' = '1', 'merge-engine' = 'partial-update');

INSERT INTO orders_wide VALUES (1001, 501,  'CREATED', 49.99, NULL);
INSERT INTO orders_wide VALUES (1001, NULL, 'PAID',    NULL,  NULL);
INSERT INTO orders_wide VALUES (1001, NULL, NULL,      54.99, 'UPS');
-- Result: 1001, 501, PAID, 54.99, UPS
```

Status stays `PAID` because the third record's status is null, and in this engine **null is not a value, it is an abstention**. That is the whole trick — and the whole gotcha: with plain partial-update you can never clear a column back to null, because the thing you'd send to clear it means "leave it alone."

The fix is **sequence groups**. A single `sequence.field` orders a whole record, which breaks when independent streams update different columns: one stream's version would gate another stream's fields. A sequence group gives each stream its own ordering field protecting its own columns:

```sql
'merge-engine' = 'partial-update',
'fields.order_version.sequence-group' = 'amount',
'fields.delivery_version.sequence-group' = 'delivery_status'
```

Each source supplies its own version and leaves the other group's version null; a null ordering value skips that group, a smaller one is ignored as stale, and a newer-or-equal one replaces the protected fields *including with null* — which is how you finally clear a value. Deletes need a deliberate choice too: by default partial-update rejects `DELETE`/`UPDATE_BEFORE`; `ignore-delete = true` ignores them, `partial-update.remove-record-on-delete = true` removes the whole row, and sequence groups retract field-by-field. Decide before connecting a source that emits retractions, not after it errors in production.

Use it for: wide-table assembly from multiple streams — the classic real-time feature/profile table.

### 3. `aggregation` — contribution, replay is a correctness bug

```sql
CREATE TABLE orders_agg (
    order_id BIGINT, items BIGINT, amount DECIMAL(12, 2), status STRING,
    PRIMARY KEY (order_id) NOT ENFORCED
) WITH (
    'bucket' = '1',
    'merge-engine' = 'aggregation',
    'fields.items.aggregate-function' = 'sum',
    'fields.amount.aggregate-function' = 'max'
    -- status: unconfigured -> last_non_null_value by default
);

INSERT INTO orders_agg VALUES (1001, 1, 49.99, 'CREATED');
INSERT INTO orders_agg VALUES (1001, 1, 49.99, 'PAID');
INSERT INTO orders_agg VALUES (1001, 2, 54.99, 'SHIPPED');
-- Result: 1001, items=4, amount=54.99, status=SHIPPED
```

Each non-key field gets an aggregate function via `fields.<field>.aggregate-function` — `sum`, `max`, `count`, `product`, `last_value`, `first_value`, `listagg`, and more; unconfigured fields default to `last_non_null_value`. Read the inputs correctly: they are **contributions, not snapshots**. Sending a running total into a `sum` field double-counts by construction, and replaying a contribution after a failure adds it again — `sum` is not idempotent, so exactly-once delivery upstream stops being a nice-to-have and becomes part of the table's correctness. Functions also differ in whether they support retractions (`sum`/`product`/`count` can undo; `max` cannot un-see a value), so check the function before promising delete support.

Use it for: streaming metrics and counters — units sold per product, max price seen, event counts per key.

### 4. `first-row` — duplicate, first *received* wins

```sql
CREATE TABLE orders_first (
    order_id BIGINT, customer_id BIGINT, status STRING, amount DECIMAL(12, 2),
    PRIMARY KEY (order_id) NOT ENFORCED
) WITH ('bucket' = '1', 'merge-engine' = 'first-row');
-- CREATED, then PAID, then SHIPPED -> result: 1001, 501, CREATED, 49.99
```

The restrictions are the definition: you **cannot** specify a `sequence.field`, and `DELETE`/`UPDATE_BEFORE` records are not accepted (configure `ignore-delete` if your source can emit them). So "first" means first *received by Paimon*, not earliest event time — a late-arriving earlier event does not win. If your dedup rule is "earliest event time," this is the wrong engine and no option fixes it. The payoff for accepting that: with `'changelog-producer' = 'lookup'`, downstream gets an insert-only changelog of newly retained keys, which is much cheaper to consume than full upserts.

Use it for: log/event dedup where any one copy is as good as another — first login per user per day, first click, idempotent ingestion of at-least-once events where the payload is identical.

## The decision, in one table

| Engine | New record means | `1001` becomes | Reach for it when | Check before shipping |
|---|---|---|---|---|
| `deduplicate` | replacement | `SHIPPED 54.99` | CDC / upsert / current state | ordering: `sequence.field` vs arrival |
| `partial-update` | patch (null = abstain) | `PAID 54.99 UPS` | wide row from many streams | null-clearing + delete semantics; sequence groups |
| `aggregation` | contribution | `items=4, max=54.99` | counters / streaming metrics | replay double-counts; retraction support per function |
| `first-row` | duplicate | `CREATED 49.99` | dedup, first copy wins | first *received*, not earliest event; no deletes |

And the streaming footnote that becomes tomorrow's whole post: for `partial-update` and `aggregation`, the input record is *not* the merged row, so a streaming reader that needs complete updated rows requires `'changelog-producer' = 'lookup'` or `'full-compaction'`. Batch `SELECT` needs none of that — it merges on read. Engine choice and changelog choice are separate dials; confusing them is how you end up with correct batch numbers and a broken downstream stream.

## Tradeoffs and gotchas

- **Pick the engine before tuning storage.** Buckets, compaction, table mode (Day 7) are performance dials. The merge engine is a *semantics* dial: changing it later cannot recover information earlier merges already discarded — a `first-row` table has thrown away every later version, a `sum` has forgotten its addends.
- **Out-of-order is the default failure mode.** Arrival order decides "latest" and "first" unless you say otherwise. `sequence.field` (whole record) and sequence groups (per column group) are how you say otherwise; `first-row` deliberately cannot.
- **Null has three meanings.** In `deduplicate` null is just a value in the winning row. In `partial-update` null means "no opinion" and cannot clear a field without sequence groups. In `aggregation`, `last_non_null_value` vs `last_value` is exactly the choice of whether null overwrites.
- **Deletes are engine-specific.** Dedup honors them, partial-update rejects them by default, aggregation depends on the function, first-row refuses them. "We might send deletes later" is a design input today, not a config tweak later.
- **Cross-partition updates differ by engine.** If a key reappears under a different partition value, `deduplicate` moves the row, `partial-update`/`aggregation` apply the update in the old partition, and `first-row` ignores the newcomer. Partition columns normally belong in the primary key precisely to avoid this conversation (Day 5).

## Interview Q&A

**Q: What is a merge engine in Paimon?** A: The table option that defines how records with the same primary key combine into one logical row — during merge-on-read and compaction. Four values: `deduplicate` (latest row, default), `partial-update` (non-null fields patch the row), `aggregation` (per-field aggregate functions), `first-row` (keep first received). It encodes what an incoming record means: replacement, patch, contribution, or duplicate.

**Q: Three streams each update different columns of a user profile. Design it.** A: Primary-key table on user id, `merge-engine = partial-update`, one sequence group per stream (`fields.<stream>_version.sequence-group = '<its columns>'`) so a stale update from one stream cannot block or overwrite another's columns, and a newer group update can clear its fields to null. Add `'changelog-producer' = 'lookup'` if downstream streaming consumers need complete merged rows. Decide delete handling up front.

**Q: Your aggregation table's totals are too high after a job restart. Why?** A: `sum` contributions are not idempotent — replayed input adds again. The merge engine faithfully aggregated what it received; the bug is upstream delivery/duplication, or sending running totals into a `sum` field. Fix exactly-once/dedup upstream, or choose functions and keys that make replay harmless.

**Q: `first-row` vs `deduplicate` with a sequence field — when is each right?** A: `first-row` keeps the first record *received*, forbids `sequence.field` and deletes, and can emit an insert-only changelog — right for dedup where copies are interchangeable. If "first" or "latest" is defined by event time or source version, use `deduplicate` with `sequence.field` so ordering follows the source's clock, not arrival.

## Practice (~30–45 min)

Use the [example](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-03-merge-engines):

1. Predict, then run: insert `(1001, 501, 'DELIVERED', 54.99, 2)` into `orders_dedup`. Does `DELIVERED` win? Now insert it with version `4`. State the rule in one sentence: what clock decides "latest"?
2. In `orders_wide`, try to clear `carrier` back to null with a plain partial update. What happens and why is that by design? Sketch the sequence-group config that would let shipping clear its own column without touching payments' `amount`.
3. Re-run the last `orders_agg` insert. What is `items` now? Explain why aggregation + `sum` makes duplicates a correctness issue, and name two upstream changes that would make replay safe.
4. Swap the insert order in `orders_first` so `SHIPPED` arrives first. What is retained? Write the precise rule — first by what clock — and one workload where that rule is wrong.
5. Pick the engine, one sentence each: (a) CDC replica of a Postgres `orders` table, (b) wide profile from three streams, (c) per-product units-sold counter, (d) first-login-per-day dedup. For each, name the gotcha you would check before shipping.

Tomorrow, Day 4: changelog — insert/update-before/update-after/delete, changelog producers (`none`/`input`/`lookup`/`full-compaction`), and consuming Paimon as a Flink source without lying to downstream.

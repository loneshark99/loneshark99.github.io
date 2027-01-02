---
layout: post
title: "Apache Paimon, Day 6: Joins — Batch, Bucket, Lookup, Regular, Temporal"
description: "Day 6 of a 10-day Apache Paimon series: the same orders/customers join three ways — co-bucketed batch join, streaming regular join with unbounded state and retractions, and processing-time lookup join against a Paimon dimension — plus where temporal joins and state TTL fit."
date: 2027-01-02 08:25:00 -0800
categories: [flink, system-design]
tags: [paimon, flink, joins, lookup-join, bucketing, state-ttl, lakehouse, interview]
series: paimon
series_day: 6
---

This is Day 6 of a 10-day series on Apache Paimon. Days 1–5 built one table up: storage, merge engines, changelog, snapshots. Today two tables meet, and the interview question is never "can it join" — everything can join. It is **who remembers what, for how long, and what gets retracted when the other side changes.**

> **Working code:** the Flink SQL example for this post is in [Blog-Demo-Apps/paimon/day-06-joins](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-06-joins) — `joins.sql` plus a README with setup, expected output, and practice. Verified against Apache Paimon **2.1.1** (latest release, 2026-11-25; docs checked 2027-01-02). Paimon is Java/Flink/Spark plus PyPaimon; there is **no official C#/.NET client**, so the examples in this series are Flink SQL. The example is docs-checked, not run-tested in the environment that published this post (no Java/Flink there) — run it and compare against the expected output.

Today's question:

> **Order `1001` belongs to customer `501`, Alice in the US. Alice moves to Canada. What does your join emit — in batch, in streaming, and in a lookup join — and what state did each one pay to answer?**

## The concept, as a model answer

Here is the answer I want to be able to give cold:

> There are three joins here, distinguished by where state lives. **Batch join**: both sides are snapshots (Day 5), state is transient inside one job, and the answer is fixed as of the snapshots read. If both tables are **co-bucketed** — same bucket count, bucket key equal to the join key — joining rows already share a bucket number, and Spark can skip the shuffle entirely (`scan.preserve-data-grouping` plus V2 bucketing; verify with `EXPLAIN`, the optimizer still decides). **Streaming regular join**: plain `JOIN` over two changelog streams keeps **both sides in Flink state forever by default**, because any future change on either side can affect any past row; when Alice's country changes, every past Alice order row is retracted (`-U`/`+U`). Bounding that state with idle-state TTL (`table.exec.state.ttl`, default `0` = never clean up) trades correctness for size: after expiry Flink forgets the key, and a late match joins against nothing. **Lookup join**: the order stream probes a Paimon dimension table `FOR SYSTEM_TIME AS OF proc_time` — a processing-time enrichment. Each lookup subtask holds a local copy of the dimension by default, so state cost is dimension size × parallelism on local disk, refreshed from Paimon; Alice's move changes only future orders and nothing already emitted is retracted. When the dimension outgrows a subtask, **shuffle lookup** (Flink 2.0+, fixed-bucket dimension, join keys containing all bucket keys) routes records by bucket so each subtask stores only its slice. An **event-time temporal join** is the fourth shape: join each order to the dimension version valid at the order's event time, from a versioned table (primary key plus event-time attribute); old versions are cleaned as the watermark passes, and later dimension changes do not rewrite emitted results. Paimon's lookup join is processing-time, not that — if you need event-time correctness, you build the versioned side from the changelog (Day 4) or answer in batch against pinned snapshots.

![The same orders and customers joined three ways: a co-bucketed batch join of two snapshots where Spark can skip the shuffle, a streaming regular join keeping both changelog sides in Flink state forever with retractions when Alice moves from US to CA and state TTL trading correctness for size, and a streaming lookup join probing a local copy of the Paimon dimension as of processing time with no retractions and shuffle lookup partitioning the dimension by bucket]({{ '/assets/images/paimon/day-06-joins.svg' | relative_url }})

The Kafka analogy you already own: a regular join is a KTable–KTable join with unbounded retention; a lookup join is enriching a stream from a state store you did not have to build, because the Paimon table *is* the materialized dimension, with snapshots and changelog included. That is the actual pitch — the dimension stops being a side database you keep in sync and becomes a table in the same format as everything else.

## Trace Alice's move through all three joins

Same data as Days 1–5, designed to join on `customer_id`:

```sql
CREATE TABLE customers (                       -- primary-key dimension
    customer_id BIGINT, name STRING, country STRING,
    PRIMARY KEY (customer_id) NOT ENFORCED
) WITH ('bucket' = '4');                       -- bucketed by PK by default

CREATE TABLE orders_fact (                     -- bucketed append fact
    order_id BIGINT, customer_id BIGINT, status STRING, amount DECIMAL(12,2)
) WITH ('bucket' = '4', 'bucket-key' = 'customer_id');

INSERT INTO customers VALUES (501, 'Alice', 'US'), (502, 'Bob', 'DE');
INSERT INTO orders_fact VALUES (1001, 501, 'SHIPPED', 54.99),
                               (1002, 502, 'CREATED', 19.99);
```

Note the design decision hiding in the DDL: co-bucketing is a property you *create at table-design time*, not an optimizer trick you request later. Same bucket count, bucket key equal to join key, on both sides. The fact table here is a bucketed append table precisely because an orders primary-key table keyed by `order_id` would bucket by `order_id`, and no query hint fixes that afterwards. Bucket key choice is join strategy choice (Day 2's warning, now with a price tag). The single-table cousin is bucket pruning: `WHERE customer_id = 501` on the complete bucket key opens only candidate buckets.

**Batch.** `orders_fact JOIN customers ON customer_id` reads two snapshots and returns `1001 SHIPPED Alice US`, `1002 CREATED Bob DE`. After Alice moves and you re-run, you get `CA` — a new answer to a new question, not a correction stream. Pin each side (`scan.snapshot-id`, tags from Day 5) and the report is reproducible next month; leave both at latest and two runs an hour apart can legitimately disagree. Co-bucketing changes only the cost (shuffle or no shuffle), never the answer.

**Streaming regular.** Feed both tables' changelogs into a plain streaming `JOIN` and Flink must remember every order and every customer, because tomorrow's customer update can rewrite yesterday's joined row. When `(501, Alice, CA)` arrives, the operator emits `-U (1001, …, Alice, US)` and `+U (1001, …, Alice, CA)` — for *every* Alice order ever seen, not just recent ones. Downstream must handle retractions, state grows with distinct keys on both sides, and the only bound is TTL: set `table.exec.state.ttl = '24 h'` and a customer update arriving after her orders' state expired retracts nothing and joins nothing; the result is silently wrong in a way no error announces. Regular join is correct-and-unbounded or bounded-and-approximate; pick consciously.

**Streaming lookup.** The production shape for enrichment:

```sql
SELECT o.order_id, o.customer_id, c.name, c.country
FROM orders_stream o
LEFT JOIN customers
  FOR SYSTEM_TIME AS OF o.proc_time AS c
  ON o.customer_id = c.customer_id;
```

Order 1001 is enriched with `Alice US` when processed. Alice moves; the next Alice order gets `CA`; the row already emitted stays `US` forever. That non-retraction is not a limitation to apologize for — it is the semantics most enrichment pipelines actually want, and it is why state is just the dimension copy, not both streams. Three failure details decide whether this works in production. First, a miss: inner join silently drops the order, left join emits null dimension fields — choose deliberately, because "orders disappeared" is a classic incident. Second, a lagging dimension: the customer row lands 30 seconds after their first order; the `LOOKUP` retry hint (`retry-predicate = 'lookup_miss'`, fixed delay, max attempts) waits for it, synchronous retry blocks later records in that subtask, and async retry (`lookup.async`, unordered output) gives up ordering to unblock them — append streams only. Third, size: the default full local copy per subtask is dimension size × parallelism; shuffle lookup partitions that copy by bucket, but only with fixed buckets and join keys covering all bucket keys, so a dimension created with dynamic buckets cannot use it. A shared query service over a fixed-bucket primary-key table is the other escape hatch when many jobs lookup the same dimension.

**Temporal, briefly.** `FOR SYSTEM_TIME AS OF o.order_time` (event time, not `proc_time`) against a versioned table answers "Alice's country *when the order happened*", even if the order arrives late. State is the dimension's versions, cleaned by watermark, and results are never retracted. Do not confuse the syntax: same `FOR SYSTEM_TIME AS OF` spelling, different time attribute, different guarantee. Paimon's documented lookup join is the processing-time one; claiming event-time temporal semantics from it in an interview is exactly the kind of error a strong interviewer is listening for.

## The decision, in one table

| Need | Join | State lives in | Alice moves → |
|---|---|---|---|
| Report / backfill, reproducible | batch, pinned snapshots/tags | transient, one job | new run, new answer |
| Batch at scale, no shuffle | co-bucketed batch (Spark) | transient, bucket-aligned | same, cheaper |
| Result must stay corrected | streaming regular | Flink, both sides, forever (or TTL) | retractions for all past rows |
| Enrich stream from dimension | lookup (`proc_time`) | local dim copy per subtask (or bucket slice) | future orders only |
| Dimension as of event time | temporal (versioned table) | dim versions, watermark-cleaned | past orders keep old version |

## Tradeoffs and gotchas

- **Co-bucketing is DDL, not a hint.** Bucket count and bucket key are fixed at creation; a primary-key table buckets by its key. Design the fact table's bucket key for the join you will run most, or pay the shuffle forever.
- **Regular join state is both sides, unbounded by default.** `table.exec.state.ttl` defaults to `0` (never). Every TTL you set is a correctness boundary: state the longest legitimate match delay and defend the number.
- **Lookup state is dimension × parallelism.** Fine for a small dimension, a disk bill for a large one. Shuffle lookup and query service both demand fixed buckets — decide before the dimension is created, not after it grows.
- **Processing time is not event time.** A lookup join enriches with what is visible *now*, including dimension updates that happened after the order's event time. Late orders get current dimension values. If finance cares, that is a temporal or batch-pinned join.
- **Misses are semantics.** Inner drops, left nulls, retry waits and blocks, async retry unorders. The join type and hint together are a data-loss decision; write it down.
- **Skew defeats buckets.** One hot `customer_id` concentrates fact rows and lookup traffic in one bucket/subtask. Bucket count does not fix a skewed key; it only spreads the cold keys.

## Interview Q&A

**Q: Batch vs streaming join over Paimon tables — what actually differs?** A: Batch joins two snapshots with transient state and a fixed, pinnable answer. Streaming splits by semantics: regular join keeps both changelog sides in Flink state indefinitely and retracts past rows on change; lookup join probes the Paimon dimension as of processing time, holds a local dimension copy per subtask, and never retracts. Same SQL family, three state contracts.

**Q: What is a bucket/co-bucketed join and what does it require?** A: Both tables share bucket count and bucket key equal to the join key, so joining rows already live in the same bucket number. Spark can then avoid the shuffle with `scan.preserve-data-grouping` and V2 bucketing enabled — verify in `EXPLAIN`. It is a table-design property: bucket key and count are set at creation, and a primary-key table buckets by its key.

**Q: Your streaming join state grows forever. Options?** A: First ask whether it should be a regular join at all: enrichment belongs in a lookup join (dimension copy, no retractions), event-time correctness in a temporal join (versions cleaned by watermark), bounded matching in an interval/window join. If regular is truly required, set idle-state TTL (`table.exec.state.ttl`) longer than the longest legitimate match delay, accepting that later matches join against forgotten state.

**Q: Lookup join vs temporal join?** A: Lookup is processing-time: enrich with the dimension version visible when the record is processed, from a lookup source like a Paimon table; past output never changes. Temporal is event-time: join to the version valid at the row's event time from a versioned table (PK plus event-time attribute), versions cleaned as the watermark advances. Same `FOR SYSTEM_TIME AS OF` syntax, different time attribute and guarantee.

## Practice (~30–45 min)

Use the [example](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-06-joins):

1. Alice moves US → CA after order 1001 was enriched. Trace exactly what each join type emits (batch re-run, lookup, regular streaming). Which downstream consumers can handle each answer?
2. The dimension grows to 50M customers and no longer fits per lookup subtask. Compare shuffle lookup (bucket count? join-key constraint? Flink version?) against a query service. What breaks if the dimension was created with dynamic buckets?
3. Orders must join payments arriving up to 3 days late, and a missed match is a billing bug. Regular join + TTL, interval join, or lookup against a Paimon payments table? Defend state size and correctness.
4. The batch report must be reproducible next month. What do you pin on each side, and why does co-bucketing change only cost, not the answer?
5. A customer row lands 30 seconds after their first order. Inner vs left lookup, retry hint, async retry: what does each emit, what blocks, what ordering do you give up?

Tomorrow, Day 7: compaction deep dive — levels, triggers, write/read amplification, tuning, and failure modes.

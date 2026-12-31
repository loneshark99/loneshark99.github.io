---
layout: post
title: "Apache Paimon, Day 1: Why Paimon Exists"
description: "Day 1 of a 10-day Apache Paimon series: why a streaming table format exists at all, how the same orders data behaves on HDFS, in a batch-first format like Iceberg/Delta, and in Paimon, with a runnable Flink SQL example and today's practice."
date: 2026-12-19 08:25:00 -0800
categories: [flink, system-design]
tags: [paimon, flink, lakehouse, streaming, lsm, system-design, interview]
series: paimon
series_day: 1
---

# Apache Paimon, Day 1: Why Paimon Exists

{% include series-nav.html %}

This is Day 1 of a 10-day series on Apache Paimon. The questions driving it are the ones I actually asked: **how is the data stored, why was Paimon created, how is it different from HDFS, and what does it provide that the others don't?** Each day takes one concept, traces the same concrete data through it, links runnable code, and ends with a practice exercise and interview questions.

> **Working code:** the Flink SQL example for this post is in [Blog-Demo-Apps/paimon/day-01-why-paimon-exists](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-01-why-paimon-exists) — `orders.sql` plus a README with setup, expected output, and practice. Verified against Apache Paimon **2.1.1** (docs 2.1, checked 2026-12-19). Paimon is Java/Flink/Spark plus PyPaimon; there is **no official C#/.NET client**, so the examples in this series are Flink SQL. The example is docs-checked, not run-tested in the environment that published this post (no Java/Flink there) — run it and compare against the expected output.

Today's question:

> **Kafka already streams, HDFS/S3 already store files, Iceberg/Delta already give me tables. What is left for Paimon to do?**

## The concept, as a model answer

Here is the answer I want to be able to give cold:

> HDFS and object storage are a *filesystem layer*: immutable files in directories. They know nothing about tables, keys, or which version of a row is current. Batch-first table formats — Iceberg, Delta — add table semantics on top of those files: snapshots, manifests, schema evolution, time travel. They were designed around batch commits: write a set of files, commit a snapshot, readers see it atomically. That works beautifully for analytics. It gets expensive when the write pattern is a *stream of small updates to existing keys* — every update is new file versions plus delete/merge bookkeeping, and a streaming reader that wants "what changed, in order" is not the native citizen.
>
> Paimon is a table format designed from the streaming side. A primary-key table keeps **one logical row per key**: incoming records merge into that row according to a merge engine. Physically, the table is split into **buckets**, each bucket has its own **LSM tree** of sorted data files — the same log-structured idea as RocksDB, but the files live on HDFS/S3/local disk and are committed through snapshots. So a Flink job can stream upserts in continuously, a batch query reads the current snapshot, and a streaming reader can follow the changelog — same table, same files, no separate serving store and no nightly dedup job deciding which row is real.
>
> It does not replace HDFS — it stores its files *on* HDFS/S3. It does not replace Kafka — Kafka is the log/transport; Paimon is the table you land and query. And if your workload is append-only batch analytics, a batch-first format may be the simpler, better-tooled choice. Paimon earns its place when updates-by-key arrive continuously and both batch and streaming readers need the result.

![Same order update on HDFS, a batch-first table format, and Apache Paimon: HDFS stores files with no row identity, a batch-first format commits new file versions in snapshots, and Paimon routes the key to a bucket LSM tree, merges versions, and serves batch and streaming reads from snapshots]({{ '/assets/images/paimon/day-01-why-paimon-exists.svg' | relative_url }})

## The same orders data, three ways

Fix the data once. Order `1001` changes three times; order `1002` never changes:

```text
1001, 501, CREATED, 49.99
1002, 502, CREATED, 19.99
1001, 501, PAID,    49.99
1001, 501, SHIPPED, 54.99
```

The question every design must answer: **who decides that the current row for 1001 is `SHIPPED 54.99`, and when do readers see it?**

### 1. Files on HDFS / S3

The four rows land in Parquet files, maybe partitioned by date. Storage is done — and nothing else is. There is no key, no "current version", no atomic table commit. A reader scanning the directory sees all three versions of `1001` and must deduplicate itself, or a scheduled job periodically rewrites a "latest" dataset. Freshness is whatever that job's schedule is. This is not a failure of HDFS; row identity was never its job. But notice: **the dedup logic now lives in your pipeline**, and every consumer either trusts the deduped copy or re-implements the rule.

### 2. Batch-first table format (Iceberg / Delta style)

Now there is a real table: snapshots point at manifests, manifests point at files, commits are atomic, readers get a consistent view and time travel. An update to `1001` is expressed as new file versions (and delete markers / merge-on-read bookkeeping, depending on format and mode). For hourly or daily MERGE batches this is clean and the ecosystem — Spark, Trino, BI tools — is mature.

The friction is the *rate and shape* of change. A stream producing thousands of small key updates per second forces either tiny commits (snapshot/metadata churn, many small files) or buffering into batches (freshness loss). And a downstream Flink job that wants each change as an event — insert, update-before, update-after, delete — is reading against the grain of a format whose native unit is the committed snapshot. None of this makes these formats bad; it makes them batch-first. If that is your workload, stop here — seriously.

### 3. Paimon primary-key table

Declare the key and let the table own the merge:

```sql
CREATE TABLE orders (
    order_id    BIGINT,
    customer_id BIGINT,
    status      STRING,
    amount      DECIMAL(12, 2),
    PRIMARY KEY (order_id) NOT ENFORCED
) WITH (
    'bucket' = '4'
);
```

Insert the same four rows (full script in the [example repo](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-01-why-paimon-exists)). A batch read returns one logical row per key:

```text
1001, 501, SHIPPED, 54.99
1002, 502, CREATED, 19.99
```

What happened underneath, in one chain — this is the chain the whole series unpacks:

1. `hash(order_id)` routes each record to one of 4 **buckets** (fixed-bucket mode; omitting `bucket` selects dynamic buckets).
2. Each bucket is an independent **LSM tree**: writers buffer, sort by key, and flush sorted files; multiple physical versions of `1001` can coexist in different sorted runs.
3. The **merge engine** — default `deduplicate`, latest version wins — defines how versions collapse into one logical row, at read time and during **compaction**.
4. Each commit publishes a **snapshot** referencing the live files, so batch readers see a consistent table and streaming readers can follow changes from a snapshot onward.

If you know RocksDB, step 2 should feel familiar: memtable → flush → sorted runs → compaction, except the "SST files" are columnar data files on a lakehouse filesystem and visibility is governed by snapshot commits, not by a single process's MANIFEST. If you know Kafka, note what is *absent*: no offsets to manage for the table itself — the snapshot is the resume point for streaming reads (Day 4 makes this precise).

You can look under the hood with system tables:

```sql
SELECT snapshot_id, commit_kind, commit_time FROM `orders$snapshots`;
SELECT bucket, file_path, file_size_in_bytes, level FROM `orders$files`;
```

Day 2 reads those outputs properly: buckets, levels, file layout.

## Tradeoffs and gotchas

- **You are buying a merge, and merges cost.** Someone always pays for collapsing versions: the writer (compaction), the reader (merge-on-read), or a background job. Paimon lets you tune where; it does not repeal the bill. Compaction tuning is Day 7.
- **Bucket count is a real decision.** Buckets bound write/read parallelism for the table (per partition, if partitioned). Too few: hot bucket, limited parallelism. Too many: small files, metadata overhead. `'bucket' = '4'` here is for a laptop demo, not a sizing recommendation.
- **Primary-key tables are not append tables.** If data only grows and never merges by key — logs, events, batch ETL — Paimon has append tables for that, and forcing a primary key on it buys merge cost for nothing. Choosing the table type by what incoming records *mean* is the first design decision.
- **Ecosystem gravity is real.** Iceberg/Delta have broader engine and catalog support today. Paimon can also expose Iceberg-compatible metadata (Day 8), but "which engines must read this table?" belongs in the decision, not after it.
- **No .NET client.** If your stack is C# services, Paimon sits behind Flink/Spark jobs; your services talk to Kafka/APIs, not to Paimon directly. Say that plainly in a design review instead of discovering it mid-project.
- **Ordering is your problem.** `deduplicate` keeps the latest version *as Paimon sees it*. If updates can arrive out of order, you need a sequence field so "latest" means latest by source version, not by arrival. (Day 3.)

## Interview Q&A

**Q: How is Paimon different from HDFS?**
A: Different layers. HDFS is distributed file storage: blocks, replication, directories. Paimon is a table format that stores its data and metadata files *on* a filesystem — HDFS, S3, or local disk — and adds schema, primary keys, snapshots, merge semantics, and changelog reads. Comparing them is like comparing a disk with a database that stores files on it.

**Q: Why not just use Iceberg/Delta for streaming upserts?**
A: You can, at batch cadence. The cost shows up with continuous small updates: frequent tiny commits, small files, delete/merge bookkeeping per update, and streaming change consumption that is not the format's native model. Paimon's LSM-per-bucket design absorbs update streams and serves both snapshot batch reads and changelog streaming reads from the same table. If updates are hourly and readers are batch BI, the batch-first format is probably the better choice — naming that boundary is the point.

**Q: Where does Paimon sit next to Kafka and RocksDB?**
A: Kafka is the durable log/transport — producers, consumers, offsets, retention. RocksDB is an embedded LSM store inside one process — Flink state, for example. Paimon is the shared table on lakehouse storage: Flink streams from Kafka into Paimon, batch engines query the snapshot, streaming jobs follow the changelog. Day 9 draws this placement properly.

**Q: What does a primary-key table guarantee that a directory of Parquet files doesn't?**
A: One logical row per key under a declared merge rule, atomic snapshot visibility for readers, and a defined way to consume changes. With raw files, all three are conventions your pipeline must enforce — and every consumer must trust.

## Practice (~30–45 min)

Use the [example](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-01-why-paimon-exists):

1. Run `orders.sql`. Confirm the batch read returns `1001 SHIPPED 54.99` and `1002 CREATED 19.99`, then read ``orders$snapshots`` and ``orders$files``. Write down how many commits and which buckets hold files.
2. Re-run with `'bucket' = '1'`. What changed in ``orders$files``, what did not change in the `SELECT` result? When would 1 bucket hurt in production?
3. Insert `1001, 501, 'DELIVERED', 54.99`. Predict the result and the snapshot count *before* running. Check yourself.
4. In 5 sentences: for this same data, where does "latest row" logic live in (a) Parquet on HDFS + nightly dedup, (b) batch-first format + periodic MERGE, (c) this Paimon table — and who pays: writer, reader, or background job?

Tomorrow, Day 2: how the data is actually stored — buckets, LSM levels, memtable/flush/compaction, and the file layout on object storage.

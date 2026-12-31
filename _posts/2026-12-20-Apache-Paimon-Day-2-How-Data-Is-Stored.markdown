---
layout: post
title: "Apache Paimon, Day 2: How Data Is Stored"
description: "Day 2 of a 10-day Apache Paimon series: buckets, one LSM tree per bucket, writer buffer and flush, Level-0 files and sorted runs, compaction into higher levels, the file layout on object storage, and reading it all back with $files and $snapshots."
date: 2026-12-20 08:25:00 -0800
categories: [flink, system-design]
tags: [paimon, flink, lsm, rocksdb, lakehouse, storage, interview]
series: paimon
series_day: 2
---

This is Day 2 of a 10-day series on Apache Paimon. Day 1 answered *why* it exists. Today is the question I actually asked first: **how is the data stored?** Same orders data, traced all the way down to files.

> **Working code:** the Flink SQL example for this post is in [Blog-Demo-Apps/paimon/day-02-how-data-is-stored](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-02-how-data-is-stored) — `storage.sql` plus a README with setup, expected output, and practice. Verified against Apache Paimon **2.1.1** (docs 2.1 + master, checked 2026-12-20). Paimon is Java/Flink/Spark plus PyPaimon; there is **no official C#/.NET client**, so the examples in this series are Flink SQL. The example is docs-checked, not run-tested in the environment that published this post (no Java/Flink there) — run it and compare against the expected output.

Today's question:

> **Order 1001 changed three times. Physically, where are those three versions, and who collapses them into one row?**

## The concept, as a model answer

Here is the answer I want to be able to give cold:

> A Paimon primary-key table is split into **buckets**. In fixed-bucket mode, `hash(bucket-key)` picks the bucket — by default the bucket key is the primary key (excluding partition columns). **Each bucket has its own LSM tree** of data files. Writers buffer records in memory, sort them by key, and flush new sorted files. Multiple physical versions of the same key can coexist in different sorted runs; a merge-on-read scan combines the runs and applies the merge engine, so the reader sees one logical row per key. **Compaction** merges runs into higher levels so reads don't have to combine ever more files. None of this is visible until a commit publishes a **snapshot**: snapshot → manifest list → manifests → the live data files. Readers resolve that metadata chain; they don't just list a directory and hope.

![How Paimon stores a primary-key table: a record is hashed into a bucket, buffered and sorted by the writer, flushed as Level-0 sorted files in that bucket's LSM tree, compacted into higher levels, and published through snapshot and manifest metadata on HDFS, S3, or local disk; readers merge versions into one logical row]({{ '/assets/images/paimon/day-02-how-data-is-stored.svg' | relative_url }})

If you know RocksDB, hold that picture and change exactly two things: the "SST files" are columnar data files (Parquet by default; ORC and Avro are also supported) living on lakehouse storage — HDFS, S3, local disk — and visibility is governed by snapshot commits shared across engines, not by one process's MANIFEST. The LSM mechanics — buffer, flush, sorted runs, compaction, read/write amplification tradeoffs — transfer almost directly. That transfer is the whole reason Paimon feels familiar to streaming engineers.

## Trace the same orders, one bucket

Fix the data from Day 1. Order `1001` changes three times; `1002` never changes:

```text
1001, 501, CREATED, 49.99
1002, 502, CREATED, 19.99
1001, 501, PAID,    49.99
1001, 501, SHIPPED, 54.99
```

Today's example deliberately uses `'bucket' = '1'` — a microscope, not a sizing choice — so every version lands in the **same** LSM tree and the file listing is readable:

```sql
CREATE TABLE orders (
    order_id    BIGINT,
    customer_id BIGINT,
    status      STRING,
    amount      DECIMAL(12, 2),
    PRIMARY KEY (order_id) NOT ENFORCED
) WITH (
    'bucket' = '1',
    'file.format' = 'parquet'
);
```

Now walk one record, `1001 PAID`, through the chain. Fix this chain once; the rest of the series hangs off it:

1. **Route.** `hash(order_id)` selects the bucket. Same key, same bucket, always — that is what makes per-bucket merging sufficient. Two different keys may share a bucket; one key never splits across buckets (in fixed-bucket mode).
2. **Buffer.** The bucket's writer holds records in a memory buffer — the memtable role. The knob is `write-buffer-size` (default `256 mb` in the current docs): "amount of data to build up in memory before converting to a sorted on-disk file." In streaming Flink jobs, checkpointing also drives flush/commit cadence, which is why checkpoint interval and small files are the same conversation (Day 7).
3. **Flush.** The buffer is sorted by primary key and written as a new data file at **Level 0**. Data files are immutable. An update never edits the file that held `CREATED`; it becomes a new physical version in a new file. Each Level-0 file is its own **sorted run**.
4. **Merge on read.** A sorted run is one or more files whose key ranges don't overlap *within* the run; different runs *can* overlap and hold different versions of `1001`. A scan combines the relevant runs, orders versions of each key, and applies the merge engine — default `deduplicate`, latest wins — returning `1001 SHIPPED 54.99` and `1002 CREATED 19.99`.
5. **Compact.** Left alone, every flush adds a run and every read merges more files — read amplification, exactly as in RocksDB. Compaction merges several runs into fewer, larger files at higher levels, dropping superseded versions as it goes. Each higher level forms one run of non-overlapping files.
6. **Commit.** Flush alone doesn't make data visible. A successful commit publishes a snapshot referencing the live file set through manifests. That snapshot is the atomic unit batch readers see, and the resume point streaming readers follow.

One honest caveat before you run it: **exact file counts are not promised.** Flush and compaction timing decide how many physical files exist after four small inserts. The logical result, the levels, and the before/after-compaction direction are the invariants to check — not "exactly 4 files."

## The file layout on storage

Under the warehouse, a simplified tree for today's unpartitioned table:

```text
default.db/orders/
├── schema/
│   └── schema-0
├── snapshot/
│   └── snapshot-<id>              (+ EARLIEST / LATEST hint files)
├── manifest/
│   ├── manifest-list-<base>
│   ├── manifest-list-<delta>
│   └── manifest-<uuid>
└── bucket-0/
    └── data-<uuid>.parquet
```

Read it as three layers. `schema/` holds versioned table definitions (fields, keys, options). `snapshot/` + `manifest/` are the metadata chain: a snapshot records schema id, commit kind, and manifest references; manifests carry file-level entries with partition, bucket, level, and statistics. `bucket-0/` holds the actual records. A partitioned table inserts a Hive-style directory — `dt=20261220/bucket-0/...` — between table and bucket. Index and changelog files can accompany data files depending on configuration (Days 4 and 8).

The sentence to remember: **logical rows ≠ files referenced by a snapshot ≠ files still present on storage.** After an update, storage can hold three versions of `1001` while the logical table has one row. After compaction, the latest snapshot may no longer reference the old files, but older retained snapshots still can — physical deletion waits for snapshot expiration. Most "Paimon is using too much disk / why is that file still there" confusion is just these three sets being conflated.

## Read the layout back: `$files` and `$snapshots`

System tables expose this through SQL (suffix syntax; back-quote it when your SQL parser needs it):

```sql
SELECT snapshot_id, schema_id, commit_kind, commit_time,
       total_record_count, delta_record_count
FROM `orders$snapshots`
ORDER BY snapshot_id;

SELECT `partition`, bucket, file_path, level, record_count, file_size_in_bytes
FROM `orders$files`
ORDER BY bucket, level, file_path;
```

How to read the output like an operator:

- **`$snapshots`** is your commit history: one row per commit, `commit_kind` distinguishing appends from compaction commits, record counts per commit. If freshness is wrong, start here: are snapshots being published at the cadence you expect?
- **`$files`** is the live file set of the latest snapshot: bucket, level, size, and `record_count` — which counts **physical** records, versions included. If `sum(record_count)` is much larger than your logical row count, you are carrying version debt that compaction hasn't collected yet.
- **Levels** tell you the LSM shape at a glance. Many Level-0 files = many sorted runs = expensive merge-on-read. Files settled at higher levels = compaction is keeping up.

Then force the issue and watch it change — the example does exactly this:

```sql
CALL sys.compact('default.orders');
```

Full compaction resolves row versions in the selected buckets and commits the resulting file changes. Query `$files` again: the file set and levels should move; the `SELECT` result must not. Note compaction can also promote a file's level through metadata instead of rewriting it — same logical compaction, less IO. Tuning when and how aggressively this runs is Day 7; today just prove to yourself that it's file-set surgery, not a logical change.

## Paimon LSM vs the RocksDB in your Flink state

| | RocksDB (embedded) | Paimon bucket |
|---|---|---|
| Memtable | in-process, WAL-backed | writer memory buffer (`write-buffer-size`) |
| Flush output | SST files on local disk | sorted Parquet/ORC/Avro files on HDFS/S3/local |
| Levels / runs | L0 overlapping, higher levels non-overlapping | same shape: L0 files are separate runs, higher levels are non-overlapping runs |
| Compaction | background, inside the process | writer-side or dedicated compaction job (Day 7) |
| Visibility | the process's MANIFEST | snapshot commits, readable by other engines |
| Who reads | the owning process | Flink, Spark, Trino, … via the table format |

The break in the analogy that matters in design reviews: RocksDB state is *private* to a job — checkpointed, restored, never queried by BI. A Paimon bucket's LSM is *shared table storage*: the same files a Flink job upserts into are what a batch engine scans. That sharing is the product; the LSM is just how it absorbs updates cheaply.

## Tradeoffs and gotchas

- **Bucket count is parallelism *and* file count.** Buckets distribute writes and affect read parallelism, per partition if partitioned. Too few: hot bucket, capped parallelism. Too many: small files and metadata overhead in every bucket. Docs guidance puts a bucket's data around **200 MB–1 GB**; `'bucket' = '1'` and Day 1's `'4'` are laptop numbers. Omitting `bucket` selects dynamic buckets instead of fixed — a different assignment mechanism with its own constraints; choose deliberately, don't default by accident.
- **Merge-on-read is the default bill.** Default mode merges versions at read time, with minor compactions on write. That's great write throughput and a read cost that grows with run count. Copy-on-write / deletion-vector modes move the bill — that's table-mode territory, revisited when merge engines land tomorrow.
- **Small flushes, small files.** Short checkpoint intervals in streaming jobs mean frequent flushes and commits: fresher data, more L0 files, more compaction work. Freshness vs file health is a dial you own, not a bug you discover.
- **Object storage is not a local disk.** Files are immutable and commits are metadata operations — good for S3/HDFS. But a design that assumes cheap in-place edits or directory-listing-as-truth will fight the format. Follow snapshot → manifest, always.
- **Append tables don't do this.** Everything above is the primary-key table story. Append-only tables have a simpler layout and no per-key merge; forcing a primary key onto append-only data buys LSM cost for nothing (Day 1's warning, now with a mechanism).

## Interview Q&A

**Q: How is data stored in Paimon?** A: Partition (optional) → buckets → one LSM tree per bucket. Writers buffer, sort by key, flush immutable sorted files at Level 0; compaction merges sorted runs into higher levels; snapshots and manifests publish which files are live. Data files are Parquet by default (ORC/Avro available) on HDFS/S3/local storage.

**Q: Where does an update to an existing key physically go?** A: Nowhere near the old file. It's a new version in a newly flushed file in the same bucket (same key hashes to the same bucket). Readers merge versions across runs under the merge engine; compaction eventually drops the superseded versions. Immutability is preserved end to end.

**Q: What's a sorted run, and why do levels matter?** A: A run is a set of files with non-overlapping key ranges, records sorted by key inside each file. Each L0 file is its own run; each higher level is one run. Read cost scales with how many runs must be merged, so compaction exists to keep run count bounded — the classic LSM read/write amplification tradeoff.

**Q: How do you debug "reads got slow / disk grew" on a Paimon table?** A: `$snapshots` for commit cadence and kinds, `$files` for live file count, levels, sizes, and physical vs logical record counts. Many L0 files or physical ≫ logical means compaction debt; old files still on disk with a healthy latest snapshot usually means retained snapshots haven't expired yet.

## Practice (~30–45 min)

Use the [example](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-02-how-data-is-stored):

1. Run `storage.sql`. Before `CALL sys.compact`, record from `orders$files`: live file count, levels present, `sum(record_count)`. Why can that sum exceed 2? Repeat after compaction. What changed, and what must never change?
2. Re-run from a clean warehouse with `'bucket' = '4'`. Which buckets hold files? Did the `SELECT` result change? Explain with `hash(order_id) -> bucket`, and name when 1 bucket vs 4 buckets hurts in production.
3. Insert `1001, 501, 'DELIVERED', 54.99` as its own statement. Predict first: logical result, the new `$snapshots` row, and whether an existing file is edited or a new one appears. Then check.
4. Walk the warehouse directory (`find /tmp/paimon-day2 -type f | sort`) and label every file: schema, snapshot, manifest, or data. Which of these would a reader on another engine actually open, and in what order?
5. In 5 sentences, map Paimon to RocksDB — buffer, flush, runs/levels, compaction — and name two places the analogy breaks.

Tomorrow, Day 3: primary-key tables and merge engines — deduplicate, partial-update, aggregation, first-row — i.e. who exactly decides what the one logical row is.

---
layout: post
title: "Apache Paimon, Day 5: Snapshots, Manifests, Schema Evolution, and Time Travel"
description: "Day 5 of a 10-day Apache Paimon series: what a snapshot actually pins (schemaId plus base/delta manifest lists, not a data copy), time travel by snapshot id and tag on order 1001, schema evolution by field id, and snapshot expiration as garbage collection."
date: 2027-01-01 08:25:00 -0800
categories: [flink, system-design]
tags: [paimon, flink, snapshots, time-travel, schema-evolution, lakehouse, interview]
series: paimon
series_day: 5
---

This is Day 5 of a 10-day series on Apache Paimon. Day 4 ended with a promise: your streaming consumer's position can expire. Today is why — and the same mechanism is what makes time travel, schema evolution, and atomic commits work at all. One idea carries all four: **a snapshot is a root of pointers, not a copy of the data.**

> **Working code:** the Flink SQL example for this post is in [Blog-Demo-Apps/paimon/day-05-snapshots-time-travel](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-05-snapshots-time-travel) — `snapshots.sql` plus a README with setup, expected output, and practice. Verified against Apache Paimon **2.1.1** (latest release, 2026-11-25; docs checked 2027-01-01). Paimon is Java/Flink/Spark plus PyPaimon; there is **no official C#/.NET client**, so the examples in this series are Flink SQL. The example is docs-checked, not run-tested in the environment that published this post (no Java/Flink there) — run it and compare against the expected output.

Today's question:

> **Order `1001` was `PAID 49.99` at snapshot 3 and is `SHIPPED 54.99` now. A finance report needs the snapshot-3 table. What exactly did Paimon keep, what does reading it cost, and when does it stop being possible?**

## The concept, as a model answer

Here is the answer I want to be able to give cold:

> Every commit publishes one small **snapshot** file, `snapshot-<id>`, ids starting at 1 and continuous. It contains no rows. It points at a **schema version** (`schemaId`, files `schema-0`, `schema-1`, …) and at two **manifest lists**: a base list (the file set inherited from before) and a delta list (what this commit changed). Manifest lists point at **manifest** files, and manifests record `ADD`/`DELETE` entries for immutable data (and changelog) files, with partition, bucket, and statistics for pruning. So a table version is a tree: snapshot → manifest lists → manifests → data files, and consecutive snapshots share almost all of it. Publishing the snapshot file is the atomic commit — before it, new files are invisible orphans; after it, every reader sees the whole commit at once. **Time travel** is picking an older root (`scan.snapshot-id`, `scan.tag-name`, timestamp) and reading the whole table through it. **Schema evolution** is a new schema file; old data files keep their old field ids and are interpreted through the mapping, never rewritten. **Snapshot expiration** is garbage collection over these roots: expire a snapshot and files no surviving snapshot or tag references are physically deleted. Defaults retain about **1 hour** (`snapshot.time-retained`) and at least **10** snapshots (`snapshot.num-retained.min`) — which is why time travel is a retention window, not an archive, unless you **tag** a snapshot to pin it.

![Order 1001 committed as CREATED, PAID, then DELIVERED with a new coupon column: each snapshot is a small file pointing at a schema version and manifest lists whose manifests ADD and DELETE shared immutable data files; reading snapshot 3 or its tag returns PAID, latest returns DELIVERED, and expiration deletes files no surviving snapshot or tag references]({{ '/assets/images/paimon/day-05-snapshots-time-travel.svg' | relative_url }})

Two analogies you already own. From RocksDB: a snapshot there pins a sequence number so compaction cannot drop versions a reader still needs — Paimon generalizes that pin from one process's memory to files on object storage, readable by any engine. From Kafka: snapshot id is like an offset, but for the whole table state, not one partition's log; Day 4's `consumer-id` records the next snapshot to read, and expiration is retention deleting segments under a lagging consumer. Same failure shape, table granularity.

## Trace order 1001 through five snapshots

Same data as Days 1–4, one insert per commit so each state is its own snapshot:

```sql
INSERT INTO orders_snapshots VALUES (1001, 501, 'CREATED', 49.99);  -- snapshot 1
INSERT INTO orders_snapshots VALUES (1002, 502, 'CREATED', 19.99);  -- snapshot 2
INSERT INTO orders_snapshots VALUES (1001, 501, 'PAID',    49.99);  -- snapshot 3
INSERT INTO orders_snapshots VALUES (1001, 501, 'SHIPPED', 54.99);  -- snapshot 4

SELECT snapshot_id, schema_id, commit_kind, commit_time
FROM `orders_snapshots$snapshots` ORDER BY snapshot_id;
```

What physically happened at snapshot 3? The writer flushed a small data file holding `1001 PAID` into bucket 0 (Day 2's LSM levels), wrote a manifest saying `ADD` that file, wrote base/delta manifest lists, then published `snapshot-3`. The `CREATED` version of 1001 was not edited or deleted — it sits in an older file, still referenced, and merge-on-read (Day 3) picks `PAID` as the logical row. Nothing about snapshot 3 copied order 1002; it inherits 1002's file through the base manifest list. That sharing is the whole trick: a commit costs O(changed files) metadata, not O(table).

Now read the past:

```sql
SELECT order_id, status, amount
FROM orders_snapshots /*+ OPTIONS('scan.snapshot-id' = '3') */
ORDER BY order_id;
-- 1001, PAID,    49.99
-- 1002, CREATED, 19.99
```

Note what this returns: the **whole table at snapshot 3**, not snapshot 3's delta. Time travel is a state read through an old root; incremental/delta reads are a different mode. And it is not free of the LSM: reading snapshot 3 still merge-reads the versions visible at that root. An old snapshot of a heavily updated table is exactly as merge-expensive as it was when it was latest — compaction since then helps latest reads, not this one, because the compacted files belong to newer roots.

### Tags: pinning a root past expiration

Snapshots expire; finance month-end must not. A **tag** names a snapshot and keeps its manifests and data files alive past snapshot expiration:

```sql
CALL sys.create_tag(`table` => 'default.orders_snapshots',
                    tag => 'before-shipping-fix',
                    snapshot_id => CAST(3 AS BIGINT));

SELECT * FROM orders_snapshots
  /*+ OPTIONS('scan.tag-name' = 'before-shipping-fix') */;
```

The division of labor: snapshots are the fine-grained, short-lived commit history (minutes to days); tags are the coarse, long-lived named versions (daily/monthly reporting, audit, rollback points). Automatic tag creation exists (`tag.automatic-creation`) precisely because "tag every day, keep 90" is the standard lakehouse pattern — it is how a streaming table presents stable daily partitions to batch readers without copying data.

### Schema evolution: new schema file, old files untouched

```sql
ALTER TABLE orders_snapshots ADD (coupon STRING);   -- creates schema-1
INSERT INTO orders_snapshots VALUES (1001, 501, 'DELIVERED', 54.99, 'SAVE5');

SELECT order_id, status, amount, coupon FROM orders_snapshots ORDER BY order_id;
-- 1001, DELIVERED, 54.99, SAVE5
-- 1002, CREATED,   19.99, NULL    <- written under schema-0, never rewritten
```

This works because columns carry stable **field ids** in the schema files. A data file records which schema version wrote it; the reader maps field ids to the current schema, filling added columns with `NULL` (or a default) and ignoring dropped ones. Rename is safe for the same reason — identity is the id, not the name — while drop-and-re-add a same-named column creates a *new* field id, so old values correctly do not resurrect. What you cannot evolve: primary keys and partition keys are fixed at creation, because bucket assignment and file layout are built on them. That constraint is a design-time decision, not a migration (Day 6 returns to bucketing).

### Expiration and stale reads: the two failure modes

Expiration runs on commit, governed by `snapshot.time-retained` (default 1 h), `snapshot.num-retained.min` (default 10), and `snapshot.num-retained.max` (default effectively unbounded). Read those defaults again: **out of the box, your time-travel window is about an hour.** That surprises everyone once. A streaming writer committing every checkpoint creates snapshots constantly, so the count floor and time floor together decide the real window; a consumer down longer than that, without `consumer-id` protection (Day 4), resumes to a missing snapshot and must re-bootstrap from `latest-full`. Tags and consumer ids are both root-pins against this GC; retention settings are how much history you pay storage for.

Stale reads are the quieter sibling. A batch reader pins the latest snapshot at job start; a long report therefore reads a consistent but increasingly old table while writers commit ahead. That is snapshot isolation doing its job — repeatable reads, no torn commits — but two jobs started an hour apart legitimately disagree, and "the table says X" is incomplete without "as of snapshot N". Put the snapshot id or tag in report metadata; it turns an argument into a lookup.

## The decision, in one table

| Need | Mechanism | Pin | Cost |
|---|---|---|---|
| Read table as of a commit | `scan.snapshot-id` / timestamp | that snapshot, while retained | merge-read at old root |
| Daily/monthly stable version | tag (`sys.create_tag`, automatic tags) | tag, past expiration | storage of pinned files |
| Streaming consumer resume | `consumer-id` (Day 4) | next snapshot to read | retention until consumed |
| Add/rename/drop column | `ALTER TABLE`, new `schema-N` | field-id mapping | none until compaction rewrites |
| Reclaim storage | snapshot expiration | — (GC over roots) | deletes unreferenced files |

## Tradeoffs and gotchas

- **Default retention is ~1 hour.** Time travel demos work; production audit does not, until you raise `snapshot.time-retained` and/or tag. Size retention from your longest consumer outage and audit requirement, not from storage optimism.
- **Old snapshots pin old files.** Compaction `DELETE`s files only in new snapshots; physical deletion waits for expiration of every root referencing them. Long retention × frequent compaction = storage amplification you chose, itemized.
- **Time travel is state, not delta, and not indexed.** Reading snapshot 3 merge-reads versions as of that root. For "what changed between A and B", use incremental reads or the changelog (Day 4), not two time-travel scans and a diff.
- **Schema evolution does not rewrite, so it does not clean.** Dropped columns still occupy old files until compaction; type changes are constrained to safe promotions. Evolution is metadata-cheap and storage-lazy.
- **Primary/partition keys are forever.** Bucketing, file layout, and merge semantics hang off them. Getting them wrong means a new table and a backfill, which is why Days 2–3 spent so long there.

## Interview Q&A

**Q: What is a Paimon snapshot, physically?** A: A small JSON file `snapshot-<id>` published atomically at commit, pointing at a schema version and base/delta manifest lists; manifests record `ADD`/`DELETE` of immutable data files. A table version is that pointer tree, shared with neighboring snapshots — no data copy per commit.

**Q: How does time travel work, and what limits it?** A: Read through an older root via `scan.snapshot-id`, `scan.tag-name`, or timestamp; you get the whole table as of that commit, merge-read at that root. It is limited by snapshot expiration (default ~1 h, min 10 snapshots): expired snapshots' unshared files are deleted. Tags pin named versions past expiration for reporting/audit.

**Q: Add a column to a billion-row Paimon table — what gets rewritten?** A: Nothing. `ALTER TABLE ADD` writes a new schema version; field ids map old files to the new schema, added column reads `NULL`/default for old rows. Files pick up the new column only when compaction rewrites them. Primary and partition keys cannot be changed.

**Q: A streaming consumer was down a weekend and cannot resume. Why, and what prevents it?** A: Its next snapshot expired under retention (default ~1 h) and the files were GC'd. `consumer-id` records its position and pins those snapshots, bounded by consumer expiration; sizing `snapshot.time-retained` to the outage window is the other half. Without a pin, recovery is re-bootstrap from latest-full.

## Practice (~30–45 min)

Use the [example](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/paimon/day-05-snapshots-time-travel):

1. On disk under `/tmp/paimon-day5/default.db/orders_snapshots/`, open `snapshot/snapshot-3` and trace `schemaId`, `baseManifestList`, `deltaManifestList` to manifest `ADD`/`DELETE` entries. Which files does snapshot 3 share with snapshot 4? Why is publishing the snapshot file the atomic commit?
2. A report ran at snapshot 3, finance at snapshot 5, and they disagree on order 1001. Explain stale reads, name which is "wrong" (neither), and say what you would pin for a daily report and what metadata you would record.
3. On a scratch copy set `'snapshot.num-retained.min' = '2'` and `'snapshot.time-retained' = '1 min'`, wait, write more commits. When does `scan.snapshot-id = '1'` start failing, and why does tagged snapshot 3 still read?
4. Drop `coupon`, then add a different `coupon`. What do old rows read, and why do field ids — not names or positions — make that answer safe?
5. Your Day 4 streaming consumer (`consumer-id`) is down for a weekend; retention is the default 1 h. What protects its position, what breaks when that protection expires, and what retention do you set instead? Defend the storage cost.

Tomorrow, Day 6: joins — batch vs streaming, bucket/co-bucketed joins, lookup vs regular vs temporal, and where join state actually lives.

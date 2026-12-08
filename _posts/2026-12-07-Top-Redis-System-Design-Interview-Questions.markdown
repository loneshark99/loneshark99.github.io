---
layout: post
title: "9 Senior & Principal-Level Redis System Design Interview Questions"
description: "Deep-dive Redis System Design interview questions covering hot keys, cache stampedes, cache penetration, fencing tokens, Lua atomicity, 50M-player leaderboards, eviction policies, Redis Cluster CROSSSLOT errors, and RDB/AOF failover gaps."
date: 2026-12-07 23:23:00 -0800
categories: [databases, system-design]
tags: [redis, system-design, interview-prep, caching, distributed-systems, redis-cluster]
---

# 9 Senior & Principal-Level Redis System Design Interview Questions

Knowing basic Redis commands is rarely enough in a senior or principal-level System Design interview. Interviewers want to see whether you recognize **production failure modes**, **concurrency traps**, **memory/latency cliffs**, and **distributed-systems tradeoffs**—and whether you know the exact mechanisms to mitigate them.

Below are **9 high-signal Redis interview questions** organized across four core themes, along with what interviewers look for and the Principal-level signals that make an answer stand out.

> **Companion Posts:** Pair this Q&A with [Redis in System Design Interviews: Cheat Sheet]({% post_url 2026-12-07-Redis-In-System-Design-Interviews-Cheat-Sheet %}), [Designing Distributed Rate Limiters with Redis]({% post_url 2026-12-07-Designing-Distributed-Rate-Limiters-With-Redis %}), and [Redis ZSET Internals]({% post_url 2026-12-07-Redis-ZSet-Internals-Skiplist-And-Hashtable %}).

---

## Quick-Reference Index

| # | Theme | Core Problem | Primary Mitigation | Principal-Level Signal |
| :--- | :--- | :--- | :--- | :--- |
| **Q1** | Caching & Scale | **Hot Key** (500k QPS on 1 shard) | L1 local cache, read replicas, key salting | `--hotkeys` (LFU) detection & write fan-out tradeoff |
| **Q2** | Caching & Scale | **Cache Stampede** (thundering herd) | Singleflight, early refresh, jittered TTLs | Preventing correlated expiry (**cache avalanche**) |
| **Q3** | Caching & Scale | **Cache Penetration** (bogus IDs) | Negative caching (`NULL`), Bloom Filter | `O(1)` rejection before touching Redis or DB |
| **Q4** | Concurrency | **Lock + GC Pause** data corruption | Monotonic **fencing tokens** validated by DB | Efficiency locks vs. correctness locks |
| **Q5** | Concurrency | **Lua vs. `MULTI/EXEC`** atomicity | Server-side Lua branching in 1 RTT | Blocking risk & `SCRIPT KILL` vs. `SHUTDOWN NOSAVE` |
| **Q6** | Data Structures | **50M-Player Leaderboard** limits | `ZSET` (Hash Table + Skip List) | Score-range sharding + approximate percentiles |
| **Q7** | Memory | **Eviction & Latency Spikes** | `allkeys-lfu` / `volatile-lru` / `noeviction` | Approximated sampling & `lazyfree-lazy-eviction` |
| **Q8** | Sharding | **Redis Cluster `CROSSSLOT`** | Hash Tags (`{user42}`) for co-location | Coarse hash tags (`{us-east}`) cause hot shards |
| **Q9** | Persistence | **Crash & Failover Data Loss** | RDB + AOF (`appendfsync everysec`) | Async replication gap & `WAIT` latency tradeoff |

---

## 1. Caching Failure Modes & Scale

<div class="architecture-diagram" role="region" aria-label="Comparison of three Redis caching failure modes: Hot Key, Cache Stampede, and Cache Penetration" tabindex="0" markdown="1">

```mermaid
flowchart LR
    subgraph HK["Q1: Hot Key"]
        direction TB
        T1["500k QPS -> 1 key"] --> S1["1 Redis Shard @ 100% CPU"]
        S1 -.->|"Fix"| F1["L1 Local Cache / Key Salting"]
    end

    subgraph CS["Q2: Cache Stampede"]
        direction TB
        T2["Hot key expires"] --> S2["10k misses hit DB at once"]
        S2 -.->|"Fix"| F2["Singleflight / Early Refresh / Jitter"]
    end

    subgraph CP["Q3: Cache Penetration"]
        direction TB
        T3["Millions of bogus IDs"] --> S3["Every request misses -> DB"]
        S3 -.->|"Fix"| F3["Bloom Filter / Negative Caching"]
    end

    classDef problem fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    classDef fix fill:#dcfce7,stroke:#16a34a,color:#14532d
    class S1,S2,S3 problem
    class F1,F2,F3 fix
```

</div>

### Q1: A celebrity posts an update, and a single Redis key starts receiving 500,000 QPS. Your Redis Cluster has 20 shards, yet one shard hits 100% CPU and starts timing out. How do you fix this?

**What interviewers look for:**

- **Recognizing the hot-key problem:** Redis Cluster shards by key hash slot, so adding more nodes will not help a single key.
- **Short-term / read-heavy fixes:** Local in-process **L1 caching** (e.g., Caffeine / `MemoryCache` with short jittered TTLs) on application servers, or **read replicas** dedicated to serving reads (accepting eventual consistency).
- **Key splitting (salting):** Duplicating the key across multiple shards (`key:1` through `key:N`) and reading from a random suffix.
- **Principal-level signal:** Mentioning how to detect hot keys in production (`redis-cli --hotkeys` with LFU eviction, or client-side sampling) and the tradeoff of key salting (writes now have to fan out to `N` keys).

---

### Q2: A heavily requested cache key expires, and 10,000 concurrent requests miss the cache and slam your primary database at the exact same millisecond. How do you prevent this?

**What interviewers look for:**

- **Naming the failure mode:** **Cache stampede** (thundering herd).
- **Request coalescing / singleflight:** Using an in-process lock or distributed mutex so only **one** request queries the DB and repopulates Redis while the other 9,999 wait or serve stale data.
- **Probabilistic early expiration (PER) / background refresh:** Refreshing hot keys before they expire so they never actually miss on the hot path.
- **Jittered TTLs:** Adding random jitter to TTLs so a batch of keys doesn't expire simultaneously (preventing a **cache avalanche**).

---

### Q3: Attackers are sending millions of requests for non-existent user IDs. Every request misses Redis and hits your database. How do you stop it?

**What interviewers look for:**

- **Identifying the failure mode:** **Cache penetration**.
- **Negative caching:** Caching `NULL` or a sentinel value in Redis with a short TTL (e.g., 30–60 seconds) so repeated misses are absorbed by Redis.
- **Bloom Filter:** Placing a Bloom Filter (either in-memory or via RedisBloom) in front of the cache to reject guaranteed non-existent IDs in `O(1)` space/time before they ever touch Redis or the DB.

---

## 2. Concurrency, Atomicity & Distributed Locks

### Q4: You built a distributed lock in Redis using `SET key token NX PX 5000`. A worker acquires the lock, pauses for 7 seconds due to a GC freeze, and then writes to the database—corrupting data that a second worker already locked. How do you prevent this?

<div class="architecture-diagram" role="region" aria-label="Sequence diagram showing how monotonic fencing tokens prevent a GC-paused worker from corrupting database state" tabindex="0" markdown="1">

```mermaid
sequenceDiagram
    participant W1 as Worker 1
    participant L as Lock Service
    participant W2 as Worker 2
    participant DB as Database (Tracks Max Token)

    W1->>L: Acquire Lock
    L-->>W1: Lock granted (Fencing Token = 33)
    Note over W1: GC Pause (7s) -> Lock TTL (5s) expires!
    W2->>L: Acquire Lock
    L-->>W2: Lock granted (Fencing Token = 34)
    W2->>DB: Write(data, token = 34)
    DB-->>W2: OK (highest_token = 34)
    Note over W1: Wakes up thinking it still holds lock!
    W1->>DB: Write(stale_data, token = 33)
    DB-->>W1: REJECTED (33 < 34)
```

</div>

**What interviewers look for:**

- **Recognizing the safety limit:** Redis locks alone cannot guarantee safety against client-side pauses (the **Martin Kleppmann critique of Redlock**).
- **Fencing tokens:** Having the lock service return a monotonically increasing token (e.g., via `INCR` or a consensus store like ZooKeeper/etcd). The downstream database rejects any write whose fencing token is lower than the highest token it has already seen.
- **Principal-level signal:** Clearly distinguishing between **efficiency locks** (avoiding duplicate work—where Redis `SET NX` + Lua unlock is great) and **correctness locks** (preventing data corruption—where you need fencing tokens or database-level optimistic concurrency / unique constraints).

---

### Q5: Why use a Lua script instead of `MULTI/EXEC` for a sliding-window rate limiter, and what is the operational risk of Lua in Redis?

**What interviewers look for:**

- **Branching:** `MULTI/EXEC` queues commands blindly and cannot execute conditional logic (`if ZCARD < limit then ZADD`). Lua evaluates conditions server-side in a single round-trip with strict atomicity.
- **Single-threaded blocking risk:** A slow Lua script freezes the entire Redis event loop for all clients.
- **Recovery nuance:** Knowing that `SCRIPT KILL` only works if the script hasn't written data yet; otherwise, you must wait it out or run `SHUTDOWN NOSAVE`.

---

## 3. Data Structures & Memory Management

### Q6: Design a real-time global leaderboard for 50 million players supporting instant score updates, top-100 queries, and "find my exact rank." Why does Redis handle this well, and where does it break?

**What interviewers look for:**

- **Choosing a Sorted Set (`ZSET`):** Combines a **Hash Table** (`O(1)` score lookup by player ID) and a **Skip List** (`O(log N)` inserts, range queries, and rank lookups via span counts).
- **Where it breaks:** A single 50M-entry `ZSET` lives on one shard, consumes several gigabytes of RAM, and becomes a single-threaded write bottleneck.
- **Principal-level signal:** Discussing sharding/bucketing the leaderboard (e.g., by **score range buckets** or regional/friend leaderboards) and using **approximate percentiles** for anyone outside the top 10,000.

---

### Q7: Your Redis instance is hitting `maxmemory` and latency is spiking. Which eviction policy do you choose, and why might `allkeys-lru` still cause issues?

**What interviewers look for:**

- **Knowing the core policies:**
  - `allkeys-lru` / `allkeys-lfu` — for pure caches.
  - `volatile-lru` — when mixing persistent keys (no TTL) and cache keys (with TTL).
  - `noeviction` — when Redis is used for queues/locks where silent data loss breaks correctness.
- **LRU vs. LFU:** Explaining that `allkeys-lfu` is often better than `allkeys-lru` when one-off scan traffic would otherwise flush out genuinely hot keys.
- **Approximation & latency:** Knowing Redis uses **approximated LRU/LFU** (sampling `maxmemory-samples` keys, default `5`) rather than a strict global linked list, and that evicting massive keys (e.g., a 10M-item Hash) synchronously can stall the main thread unless `lazyfree-lazy-eviction` is enabled.

---

## 4. Scaling, Sharding & Persistence

### Q8: You migrate from standalone Redis to Redis Cluster, and suddenly your multi-key Lua scripts and `MGET` calls start failing with `CROSSSLOT` errors. Why, and how do you fix it?

**What interviewers look for:**

- **Understanding 16,384 hash slots:** Redis Cluster maps every key via `CRC16(key) % 16384`. Multi-key commands and Lua scripts require all keys to reside on the **same hash slot**.
- **Hash Tags (`{...}`):** Wrapping the shared entity ID in curly braces (e.g., `rate:{user42}:curr` and `rate:{user42}:prev`) so Redis hashes only the substring inside `{}` and co-locates both keys on the same shard.
- **Principal-level signal:** Warning that overusing coarse hash tags (like `{us-east}`) creates severe **slot skew** and **hot shards**.

---

### Q9: You need Redis to survive a node crash without losing data. Compare RDB and AOF—and explain why a Redis Cluster failover can still lose acknowledged writes.

**What interviewers look for:**

- **RDB (Snapshots):** Point-in-time fork-and-dump. Fast restarts and compact files, but loses minutes of data between snapshots and can cause latency/memory spikes during `fork()` (**Copy-on-Write**).
- **AOF (Append-Only File):** Logs every write command. `appendfsync everysec` is the standard balance (at most ~1 second of data loss); `always` is durable but kills throughput.
- **Async replication gap:** Even with AOF enabled, Redis replication to replicas is **asynchronous**. If a primary acknowledges a write to a client and crashes before streaming it to the replica, the promoted replica will not have that write. *(Mentioning `WAIT` for synchronous replication—and its latency cost—is a strong bonus.)*

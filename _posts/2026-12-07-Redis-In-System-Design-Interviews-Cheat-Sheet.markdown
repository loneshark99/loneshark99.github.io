---
layout: post
title: "Redis in System Design Interviews: Where It Fits, Which Data Structure, and How It Works"
description: "A complete System Design interview playbook for Redis—mapping 14 classic interview problems to the exact Redis data structures, commands, decision flowchart, and operational gotchas."
date: 2026-12-07 14:55:00 -0800
categories: [databases, system-design]
tags: [redis, system-design, caching, rate-limiting, data-structures, interview-prep]
---

# Redis in System Design Interviews: Where It Fits, Which Data Structure, and How It Works

In almost every distributed-systems interview, **Redis** comes up—not just as a simple key-value cache, but as a multi-model in-memory Swiss Army knife. The difference between a generic *"put Redis in front of the DB"* answer and a strong senior/staff answer is knowing **exactly where Redis sits**, **which data structure fits**, **what commands power it**, and **which operational gotchas to call out**.

This guide maps **14 classic System Design interview problems** directly to Redis's core data structures—Strings, Sorted Sets (`ZSET`), Hashes, Lists, Sets, Streams, Bitmaps, HyperLogLog, Geospatial indexes, and Bloom Filters.

---

## 1. Choosing the Right Redis Data Structure in 30 Seconds

<div class="architecture-diagram" role="region" aria-label="Decision flowchart for picking the right Redis data structure in a system design interview" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    Q["What access pattern does your component need?"]

    Q -->|"Cache, counter,<br/>TTL, or lock"| STR["Strings<br/>GET / SET EX / MGET<br/>INCR / SET NX PX / GETDEL"]
    Q -->|"Ordering, Top-K,<br/>rank, or time window"| ZSET["Sorted Sets (ZSET)<br/>ZADD / ZREVRANGE<br/>ZREVRANK / ZREMRANGEBYSCORE"]
    Q -->|"Flat object with<br/>field-level updates"| HASH["Hashes<br/>HSET / HMGET / HINCRBY<br/>HEXPIRE (Redis 7.4+)"]
    Q -->|"Capped feed,<br/>FIFO, or event log"| SEQ{"Need consumer groups,<br/>persistence & ACKs?"}
    SEQ -->|No| LIST["Lists<br/>LPUSH / RPOP / BRPOP<br/>LTRIM / LRANGE"]
    SEQ -->|Yes| STREAM["Streams<br/>XADD / XGROUP<br/>XREADGROUP / XACK"]
    Q -->|"Uniqueness or<br/>set algebra"| SET["Sets<br/>SADD / SISMEMBER<br/>SINTER / SDIFF"]
    Q -->|"Massive-scale analytics,<br/>geo, or DB shield"| PROB{"Exact bits, approx count,<br/>radius, or membership?"}
    PROB -->|"Dense int IDs"| BIT["Bitmaps<br/>SETBIT / BITCOUNT / BITOP"]
    PROB -->|"~12 KB approx count"| HLL["HyperLogLog<br/>PFADD / PFCOUNT / PFMERGE"]
    PROB -->|"Radius search"| GEO["Geospatial (ZSET)<br/>GEOADD / GEOSEARCH"]
    PROB -->|"Definitely-not-seen"| BF["Bloom Filter<br/>BF.RESERVE / BF.EXISTS"]

    classDef root fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef core fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef prob fill:#dcfce7,stroke:#16a34a,color:#14532d
    class Q,SEQ,PROB root
    class STR,ZSET,HASH,LIST,STREAM,SET core
    class BIT,HLL,GEO,BF prob
```

</div>

*Diagram 1: A quick decision tree for mapping interview requirements to the right Redis primitive.*

---

## 2. Master Reference: 14 System Design Interviews Using Redis

| System Design Interview | Where Redis Sits | Data Structure | Commands & How It Works | Key Interview Gotcha |
| :--- | :--- | :--- | :--- | :--- |
| **1. Distributed Rate Limiter** (API Gateway) | Edge / API Gateway middleware | **Strings**, **ZSET**, **Hash + Lua** | • **Fixed Window:** `INCR` + `EXPIRE`<br/>• **Sliding Window Log:** `ZREMRANGEBYSCORE` + `ZCARD` + `ZADD` (Lua)<br/>• **Token Bucket:** `HSET`/`HMGET` (`tokens`, `last_ts`) in Lua | Fixed window allows **2× boundary bursts**; ZSET uses `O(limit)` RAM per user; Hash Token Bucket is `O(1)` RAM. |
| **2. Real-Time Leaderboard** (Gaming / Strava / Chess) | Ranking Service | **ZSET** | `ZADD GT` (personal best), `ZINCRBY` (add points), `ZREVRANGE 0 9 WITHSCORES` (Top-K), `ZREVRANK` (`O(log N)` rank), `ZSCORE` (`O(1)`). | >100k items becomes a **Big Key**. For 100M+ users, shard by region/tier or pair coarse histograms with an exact Top-10k ZSET. |
| **3. Ticketmaster / Flash Sale / Hotel Booking** | Reservation & Inventory Service | **Strings**, **ZSET** | • `SET lock:seat42 uuid NX PX 15000` (distributed lock)<br/>• `DECR stock:sku` (atomic inventory)<br/>• `ZADD holds <expire_ts> seat42` (unpaid hold expiration) | Never unlock with plain `DEL`—use **Lua compare-and-delete**. Keep final booking durability in a transactional DB ([see our Ticketing design]({% post_url 2026-12-06-Ticketing-Reservations-Flash-Crowds-And-Payment-Sagas %})). |
| **4. Uber / Lyft / DoorDash / Yelp** (Proximity) | Location & Dispatch Service | **Geo (ZSET)**, **Strings** | • `GEOADD drivers lon lat id` & `GEOSEARCH BYRADIUS 3 km ASC WITHDIST`<br/>• `SET lock:driver:7 ride99 NX PX 5000` (prevent double-dispatch)<br/>• `SET driver:7:alive 1 EX 15` (heartbeat TTL) | Geo is internally a **ZSET with 52-bit Geohash scores** (`O(log N + M)`). Shard Geo keys by city/geohash cell to avoid hot shards. |
| **5. Twitter / Instagram News Feed & Social Graph** | Timeline & Graph Cache | **Lists**, **Sets**, **Strings** | • `LPUSH` + `LTRIM 0 999` (precomputed home timeline / capped feed)<br/>• `SINTER` (mutual friends), `SDIFF` (friend recommendations)<br/>• `MGET` (hydrate post/user objects in 1 RTT), `INCR` (likes/views) | Don't fan-out-on-write for celebrities (millions of `LPUSH`es)—use **hybrid fan-out** (pull on read for celebrities). |
| **6. WhatsApp / Slack / Chat & Presence** | Gateway / Presence / Delivery Layer | **Strings**, **Hashes**, **Streams** | • `SET presence:u1 online EX 30` (heartbeat TTL)<br/>• `HINCRBY unread:u1 channel5 1` (unread counters)<br/>• `XADD` / `XREADGROUP` / `XACK` (ordered delivery & offline queues) | Unlike Pub/Sub (fire-and-forget), **Streams persist messages** and track unacked delivery via `XPENDING`. |
| **7. E-Commerce Cart, Sessions & Auth** (Amazon) | Session / Cart / Auth Service | **Hashes**, **Strings** | • `HSET` / `HINCRBY cart:u42 sku:9 1` (field-level updates without overwrite races)<br/>• `HEXPIRE` (Redis 7.4+ per-field promo/flag TTL)<br/>• `GETDEL otp:u1` (atomic one-time OTP/reset token) | Use **Hash** for partial field updates; use **JSON String** only if always read/written as one immutable blob. |
| **8. URL Shortener** (TinyURL / Bitly) | Redirect & Analytics Layer | **Strings**, **Bloom Filter**, **HyperLogLog** | • `GET`/`SET EX` (hot short-code -> long-URL cache)<br/>• `BF.EXISTS` (block DB lookups for non-existent short codes)<br/>• `INCR` (total clicks) + `PFADD`/`PFCOUNT` (unique visitors) | Bloom Filter eliminates **cache penetration** (zero false negatives; configurable ~1% false positive rate). |
| **9. Delayed Job Scheduler / Retry Queue** | Orchestrator / Worker Pool | **ZSET**, **Lists**, **Streams** | • `ZADD delayed <run_at_ms> job_id` + `ZRANGE -inf <now> BYSCORE` / `ZPOPMIN` (scheduled & backoff retries)<br/>• `LPUSH` / `BRPOP` (simple FIFO) or **Streams** (`XREADGROUP`/`XACK`) for at-least-once workers | `LPUSH`/`BRPOP` loses jobs if a worker crashes mid-processing; use **Streams + `XPENDING`** for crash recovery. |
| **10. Real-Time Analytics (DAU / WAU / Retention)** | Metrics / Telemetry Service | **Bitmaps**, **HyperLogLog** | • **Exact DAU & Retention:** `SETBIT dau:d1 uid 1`, `BITCOUNT`, `BITOP AND` (Day-1 & Day-2)<br/>• **Approx Unique Views/WAU:** `PFADD` + `PFMERGE` (7 daily HLLs) + `PFCOUNT` | **Bitmap gotcha:** sparse high offsets (`uid = 1B`) immediately allocate ~125 MB! Use HLL (~12 KB fixed) for sparse/UUID IDs. |
| **11. Web Crawler / Ad-Click Deduplication** | URL Frontier & Dedup Layer | **Bloom Filter**, **Sets**, **Strings** | • `BF.EXISTS` / `BF.ADD` (seen-URL / seen-click dedup across billions of items)<br/>• `SET domain:lock NX PX` (per-host crawl politeness throttling) | Standard Bloom Filters cannot delete items—use Cuckoo Filters or rotating time-bucketed Bloom Filters if expiry is required. |
| **12. Search History & Typeahead / Autocomplete** | Search Service | **Lists**, **ZSET** | • `LPUSH recent:u1 query` + `LTRIM 0 9` (last 10 recent searches in `O(1)`)<br/>• `ZADD` (top-K trending queries / prefix suggestions) | Always cap Lists with `LTRIM` and Streams with `MAXLEN ~` so keys never grow unbounded. |
| **13. High-Read Content Cache** (YouTube / Netflix / Reddit) | Between App Servers & Primary DB | **Strings**, **Bloom Filter** | • `MGET` / `SET EX` (cache-aside with jittered TTLs)<br/>• `SET lock:key uuid NX PX` (single-flight mutex to prevent **cache stampede**)<br/>• `BF.EXISTS` (prevent **cache penetration**) | Add **TTL jitter** to avoid synchronized mass expiration (**thundering herd**). |
| **14. Virtual Waiting Room** (Flash Crowds) | Edge / Queue Coordinator | **ZSET**, **Strings** | • `ZADD queue <join_ts> session_id` + `ZRANK` (live queue position)<br/>• `INCR` + `EXPIRE` (admission rate limit) | Don't rely on async-replicated Redis alone as the sole source of truth for strict capacity grants during failover ([see our Waiting Room design]({% post_url 2026-12-06-Designing-A-Distributed-Virtual-Waiting-Room %})). |

---

## 3. Core Patterns & Commands by Module

### Module 1: Strings, TTLs, Atomic Counters & Distributed Locks

Strings are binary-safe byte arrays up to 512 MB. They power caching, feature flags, atomic counters, one-time tokens, and distributed locks.

```redis
# Batch multiple keys in ONE network round-trip (critical for tail latency)
MSET cfg:theme "dark" cfg:lang "en" cfg:region "us-west-2"
MGET cfg:theme cfg:lang cfg:missing

# Atomic counters (single-threaded event loop = zero lost updates)
INCR views:post1
INCRBY views:post1 10

# Distributed lock: NX (only if absent) + PX (auto-expire to avoid deadlock on crash)
SET lock:order42 "worker-A-uuid" NX PX 15000

# Atomic one-time token (OTP / password reset)
SET otp:u1 "482910" EX 120
GETDEL otp:u1
```

**Interview Deep-Dives to Mention:**
- **How Redis expires keys:** Redis combines **lazy expiration** (check & delete on access, zero wasted CPU) with **active periodic expiration** (10×/sec, sample 20 random TTL keys, delete expired ones, and repeat if >25% were expired, bounded to <=25% CPU time).
- **`TTL` return values:** `-1` means the key exists with no expiration; `-2` means the key does not exist or has expired.
- **Safe Lock Release:** Never release a lock with plain `DEL`—if Worker A stalls past the TTL, Worker B acquires the lock, and Worker A's late `DEL` deletes Worker B's lock. Always use an atomic **Lua compare-and-delete** script checking the owner UUID.

<div class="architecture-diagram" role="region" aria-label="Sequence diagram showing why plain DEL breaks distributed locks after GC pause and how atomic Lua compare-and-delete fixes it" tabindex="0" markdown="1">

```mermaid
sequenceDiagram
    autonumber
    participant A as Worker A
    participant R as Redis
    participant B as Worker B

    A->>R: SET lock:order42 "uuid-A" NX PX 5000
    R-->>A: OK (lock acquired)
    Note over A: Worker A stalls (GC pause > 5s)
    Note over R: TTL expires -> lock:order42 auto-deleted
    B->>R: SET lock:order42 "uuid-B" NX PX 5000
    R-->>B: OK (Worker B now owns lock!)
    Note over A: Worker A wakes up & tries to unlock
    A->>R: Lua: if GET(key) == "uuid-A" then DEL(key)
    R-->>A: 0 (owner mismatch -> Worker B's lock preserved!)
```

</div>

*Diagram 2: Distributed lock safety—TTL prevents deadlocks on crash, while atomic Lua compare-and-delete prevents a stalled worker from deleting another worker's lock.*

---

### Module 2: Sorted Sets (`ZSET`) — Leaderboards, Priority Queues & Sliding Windows

A ZSET pairs a hash table (`O(1)` score lookup) with a skip list (`O(log N)` ordering, rank, and range scans)—or a compact `listpack` when small. *(For a deep dive into the C structs, `span`-based ranking, and C# skiplist implementation, see [Inside Redis Sorted Sets (ZSET)]({% post_url 2026-12-07-Redis-ZSet-Internals-Skiplist-And-Hashtable %}).)*

```redis
# Leaderboard with personal-best update (GT = update only if new score > old score)
ZADD lb 1500 alice 2400 bob 3100 diana
ZADD lb GT 2900 alice
ZINCRBY lb 350 alice

# Top 3 + O(log N) individual rank (0 = #1 place)
ZREVRANGE lb 0 2 WITHSCORES
ZREVRANK lb alice

# Delayed job queue / sliding-window log pruning
ZADD delayed_jobs 1000 "job:a" 1005 "job:b" 1050 "job:d"
ZRANGE delayed_jobs -inf 1010 BYSCORE WITHSCORES
ZPOPMIN delayed_jobs 1
ZREMRANGEBYSCORE delayed_jobs -inf 1010
```

**Complexity Cheat Sheet:** `ZADD` / `ZREM` / `ZINCRBY` / `ZRANK` = `O(log N)` | `ZSCORE` / `ZCARD` = `O(1)` | `ZRANGE` = `O(log N + M)`.

<div class="architecture-diagram" role="region" aria-label="Flowchart of a ZSET sliding-window rate limiter executing atomically in Lua" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    REQ["Incoming Request<br/>user_id, now_ms"] --> GW["API Gateway"]
    GW --> LUA["Atomic Lua Script on ZSET"]
    subgraph ZSET_STEPS["Inside Single-Threaded Redis"]
        direction LR
        S1["1. ZREMRANGEBYSCORE<br/>0 to (now - window)"] --> S2["2. ZCARD key<br/>Count active hits"]
        S2 --> S3{"count < limit?"}
        S3 -->|Yes| S4["3. ZADD now req_id<br/>+ PEXPIRE window"]
        S3 -->|No| S5["Reject (0)"]
    end
    LUA --> S1
    S4 --> OK["200 OK -> Forward to Service"]
    S5 --> REJ["429 Too Many Requests"]

    classDef ok fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef rej fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    classDef step fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class OK,S4 ok
    class REJ,S5 rej
    class GW,LUA,S1,S2,S3 step
```

</div>

*Diagram 3: Exact Sliding-Window Log rate limiting using a ZSET inside a single atomic Lua script—eliminating the 2× boundary burst of Fixed Window counters.*

---

### Module 3: Hashes — Objects, User Sessions & Shopping Carts

Hashes store field–value pairs inside a single key, avoiding full-object deserialization and concurrent read-modify-write overwrite races.

```redis
HSET user:42 name "Yash" tier "pro" logins 1
HMGET user:42 name tier
HINCRBY user:42 logins 1

# Per-field expiration (Redis 7.4+): expire temporary promo/session flags independently
HSET user:42 temp_promo "SAVE20"
HEXPIRE user:42 20 FIELDS 1 temp_promo
HTTL user:42 FIELDS 2 name temp_promo
```

**Interview Deep-Dive — Hash vs. JSON String:**
- Choose **Hash** when reading or mutating individual fields (`HINCRBY cart:1 sku:9 1`)—saves network bandwidth, prevents overwrite races, and packs tightly in `listpack` memory when small.
- Choose **JSON String** (or RedisJSON) when the object is deeply nested or always read and written as one immutable blob.

<div class="architecture-diagram" role="region" aria-label="Comparison of concurrent partial updates on a Redis Hash versus a serialized JSON String" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    subgraph HASH_PATH["Redis Hash (Atomic Field Updates)"]
        direction TB
        W1["Req 1: HINCRBY cart:u42 sku:9 1"] --> H["Hash: cart:u42<br/>sku:9 -> 2<br/>promo -> SAVE20 (HEXPIRE 20s)"]
        W2["Req 2: HSET cart:u42 promo SAVE20"] --> H
    end
    subgraph JSON_PATH["Serialized JSON String (Lost-Update Risk)"]
        direction TB
        J1["Req 1: GET blob -> edit sku:9 -> SET blob"] --> J["String: cart:u42<br/>Last writer overwrites<br/>the other request's field!"]
        J2["Req 2: GET blob -> edit promo -> SET blob"] --> J
    end

    classDef good fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef warn fill:#fef3c7,stroke:#d97706,color:#78350f
    class W1,W2,H good
    class J1,J2,J warn
```

</div>

*Diagram 4: Hashes let concurrent requests safely mutate independent fields (and attach per-field `HEXPIRE` TTLs in Redis 7.4+) without read-modify-write races.*

---

### Module 4: Lists, Sets & Streams

```redis
# Lists: capped "last 3 recent searches" feed in O(1)
LPUSH recent:u1 "redis" "kafka" "docker" "kubernetes"
LTRIM recent:u1 0 2
LRANGE recent:u1 0 -1

# Sets: O(1) membership, mutual friends (SINTER), recommendations (SDIFF)
SADD friends:alice bob charlie diana eve
SADD friends:frank charlie eve grace
SINTER friends:alice friends:frank
SDIFF friends:alice friends:frank

# Streams: persistent event log + consumer groups + explicit ACKs
XADD events MAXLEN ~ 1000 * type purchase user u1 amount 49
XGROUP CREATE events analytics-group 0
XREADGROUP GROUP analytics-group consumer-1 COUNT 1 STREAMS events >
XPENDING events analytics-group
# XACK events analytics-group <entry-id>
```

**Interview Deep-Dive — List vs. Pub/Sub vs. Streams:**
- **Pub/Sub** is fire-and-forget (offline subscribers miss messages).
- **Lists (`LPUSH`/`BRPOP`)** persist unread jobs, but a popped job is lost if the worker crashes mid-flight.
- **Streams** persist an append-only log, fan out across multiple **consumer groups**, track in-flight messages with `XPENDING`, and guarantee at-least-once delivery with `XACK`.

<div class="architecture-diagram" role="region" aria-label="Redis Streams architecture with producer XADD, consumer groups XREADGROUP, XPENDING tracking, and XACK" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    P["Producers<br/>XADD MAXLEN ~ 1000 *"] --> LOG["Redis Stream<br/>Append-Only Event Log<br/>1796650000-0, -1, -2..."]
    LOG -->|"XREADGROUP >"| G1["Consumer Group: analytics"]
    LOG -->|"XREADGROUP >"| G2["Consumer Group: billing"]
    G1 --> C1["Consumer 1"]
    G1 --> C2["Consumer 2"]
    C1 -->|"In-flight tracked"| PEL["XPENDING (PEL)<br/>Unacked Entry IDs"]
    C1 -->|"Processed OK"| ACK["XACK -> Remove from PEL"]
    PEL -. "Worker crash -> XAUTOCLAIM" .-> C2

    classDef prod fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef stream fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef ack fill:#dcfce7,stroke:#16a34a,color:#14532d
    class P prod
    class LOG,G1,G2,C1,C2,PEL stream
    class ACK ack
```

</div>

*Diagram 5: Redis Streams deliver Kafka-like consumer groups with a Pending Entries List (`XPENDING`) so crashed workers' messages can be reclaimed instead of lost.*

---

### Module 5: Bitmaps, HyperLogLog, Geospatial & Bloom Filters

```redis
# Bitmaps: 1 bit per dense integer user ID (exact DAU & retention)
SETBIT dau:day1 42 1
SETBIT dau:day2 42 1
BITOP AND dau:retained dau:day1 dau:day2
BITCOUNT dau:retained

# HyperLogLog: approximate cardinality in ~12 KB fixed RAM (0.81% std error)
PFADD hll:day1 u1 u2 u3 u1
PFADD hll:day2 u3 u4 u5
PFMERGE hll:wau hll:day1 hll:day2
PFCOUNT hll:wau

# Geospatial (internally a ZSET with 52-bit Geohash scores)
GEOADD drivers -122.4194 37.7749 driver:1 -122.4089 37.7858 driver:2
GEOSEARCH drivers FROMLONLAT -122.4100 37.7800 BYRADIUS 3 km ASC WITHDIST

# Bloom Filter (Redis Stack): zero false negatives, blocks DB cache penetration
BF.RESERVE bf:emails 0.01 10000
BF.MADD bf:emails alice@example.com bob@example.com
BF.EXISTS bf:emails nobody@example.com   # -> 0 (DEFINITELY absent, skip DB!)
```

**Bitmap Gotcha:** Bitmaps allocate memory up to `max_offset / 8` bytes. Calling `SETBIT key 1000000000 1` for a single sparse user ID immediately allocates **~125 MB**! Only use Bitmaps for dense sequential integer IDs; use **HyperLogLog** for sparse IDs or UUIDs.

<div class="architecture-diagram" role="region" aria-label="Cache penetration protection using a Redis Bloom Filter in front of cache-aside and the primary database" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    REQ["Read Request<br/>(e.g., short_code / user_id)"] --> BF{"Bloom Filter<br/>BF.EXISTS?"}
    BF -->|"0 (Definitely Absent)"| FAST404["Return 404 Immediately<br/>Zero DB Load!"]
    BF -->|"1 (Possibly Exists)"| CACHE{"Redis String Cache<br/>GET key"}
    CACHE -->|Hit| HIT["Return Cached Value"]
    CACHE -->|Miss| LOCK["Single-Flight Lock<br/>SET lock NX PX"]
    LOCK --> DB["Query Primary DB<br/>& Backfill Cache (SET EX)"]

    classDef shield fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef warn fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef cache fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class BF,FAST404,HIT shield
    class CACHE,LOCK cache
    class DB warn
```

</div>

*Diagram 6: Combining a Bloom Filter (`BF.EXISTS`) with Cache-Aside and a single-flight lock (`SET NX PX`) protects the primary database from both **cache penetration** (missing IDs) and **cache stampedes** (hot key expiry).*

---

## 4. 30-Second Interview Cheat Sheet

- **Need `O(1)` cache, counter, TTL, or lock?** -> **String** (`GET`/`SET EX`, `MGET`, `INCR`, `SET NX PX` + Lua unlock)
- **Need ordering, Top-K, rank, or time-based pruning?** -> **ZSET** (`ZADD`, `ZREVRANGE`, `ZREVRANK`, `ZREMRANGEBYSCORE`)
- **Need flat object with partial field updates or per-field TTL?** -> **Hash** (`HSET`, `HINCRBY`, `HEXPIRE`)
- **Need capped recent feed or simple FIFO?** -> **List** (`LPUSH` + `LTRIM` / `BRPOP`)
- **Need durable event log with consumer groups & ACKs?** -> **Stream** (`XADD`, `XREADGROUP`, `XACK`)
- **Need exact set math (mutuals / tags)?** -> **Set** (`SADD`, `SINTER`, `SDIFF`)
- **Need exact boolean tracking for dense int IDs?** -> **Bitmap** (`SETBIT`, `BITOP AND`, `BITCOUNT`)
- **Need approximate unique count at billion scale in ~12 KB?** -> **HyperLogLog** (`PFADD`, `PFMERGE`, `PFCOUNT`)
- **Need "definitely not seen" check to protect your DB?** -> **Bloom Filter** (`BF.EXISTS`)
- **Need nearby radius search?** -> **Geo** (`GEOADD`, `GEOSEARCH`)

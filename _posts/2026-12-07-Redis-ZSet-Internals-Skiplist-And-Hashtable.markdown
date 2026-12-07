---
layout: post
title: "Inside Redis Sorted Sets (ZSET): How Skiplists and Hash Tables Work Together"
description: "A deep dive into Redis ZSET internals—dynamic listpack vs. dual dict + skiplist encodings, span-based O(log N) ranking, why skiplists beat balanced trees, leaderboard walkthroughs, production use cases, and operational gotchas at scale."
date: 2026-12-07 14:05:00 -0800
categories: [databases, system-design]
tags: [redis, zset, skiplist, data-structures, leaderboard, rate-limiting, system-design]
---

# Inside Redis Sorted Sets (ZSET): How Skiplists and Hash Tables Work Together

A **Sorted Set (`ZSET`)** is one of Redis's signature data structures. It stores **unique string members**, each associated with a **64-bit floating-point score**, while keeping all members ordered by score (and lexicographically by member name when scores tie).

What makes a ZSET remarkable is that it delivers **two competing access patterns at the same time**:

- **`O(1)` point lookups by member** (e.g., *"What is Alice's current score?"* via `ZSCORE`)
- **`O(log N)` ordering, ranking, and range queries** (e.g., *"What is Alice's global rank?"* via `ZREVRANK`, or *"Give me the Top 10 players"* via `ZREVRANGE`)

No single classic data structure gives you both. A hash table has `O(1)` lookups but no ordering; a sorted tree or skiplist has `O(log N)` ordering but cannot find an arbitrary member without knowing its score first. Redis solves this by pairing **both structures together**—and using a compact contiguous byte array when the set is small.

---

## 1. Dynamic Internal Encodings: `listpack` vs. Dual Structure

To balance RAM efficiency and CPU speed, Redis dynamically chooses a ZSET's internal encoding based on two configuration thresholds:

| Config Parameter | Default | Meaning |
| :--- | :--- | :--- |
| `zset-max-listpack-entries` | `128` | Maximum number of member–score pairs before converting |
| `zset-max-listpack-value` | `64` bytes | Maximum byte length of any single member before converting |

### Small ZSETs: `listpack` (`OBJ_ENCODING_LISTPACK`)

When a ZSET stays within both thresholds, Redis packs all `(member, score)` pairs into a **listpack**—a single contiguous byte array (which replaced the legacy `ziplist` to eliminate cascade-update reallocations).

```text
listpack (single contiguous allocation in RAM)
+------------+----------+------------+---------+-----------+---------+-----+-----+
| totalBytes | numElems | "bob"      | "1500"  | "alice"   | "4200"  | ... | EOF |
+------------+----------+------------+---------+-----------+---------+-----+-----+
                         <-- sorted ascending by score; zero pointer chasing -->
```

Because every entry sits sequentially in memory, scanning a small listpack fits cleanly inside **CPU L1/L2 cache lines** with minimal per-element metadata overhead. Linear scans over <= 128 small items in contiguous RAM are often faster in wall-clock time than chasing pointers across heap-allocated nodes.

### Large ZSETs: Dual Structure (`OBJ_ENCODING_SKIPLIST`)

The moment a ZSET exceeds either `zset-max-listpack-entries` or `zset-max-listpack-value`, Redis transparently converts it into a **dual structure** (`struct zset`) combining a **hash table (`dict`)** and a **skiplist (`zskiplist`)**:

<div class="architecture-diagram" role="region" aria-label="Redis ZSET encoding lifecycle showing transition from contiguous listpack to dual dict and skiplist structure" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    START["ZADD on new key"] --> CHECK{"entries <= 128<br/>AND<br/>member <= 64 bytes?"}
    CHECK -->|Yes| LP["OBJ_ENCODING_LISTPACK<br/>Contiguous byte array<br/>L1/L2 cache-friendly, low RAM"]
    LP -->|"Next ZADD exceeds<br/>either threshold"| CONV["One-way Conversion<br/>zsetConvert()"]
    CHECK -->|No| DUAL
    CONV --> DUAL["OBJ_ENCODING_SKIPLIST<br/>Dual Structure"]
    DUAL --> DICT["Hash Table (dict)<br/>member -> score<br/>O(1) lookup"]
    DUAL --> ZSL["Skiplist (zskiplist)<br/>(score, member) + span<br/>O(log N) rank & range"]

    classDef fast fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef dual fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef decision fill:#fef3c7,stroke:#d97706,color:#78350f
    class LP fast
    class DUAL,DICT,ZSL dual
    class CHECK,CONV decision
```

</div>

*Diagram 1: Redis keeps small ZSETs in a contiguous `listpack` and upgrades them to the dual `dict` + `zskiplist` representation as soon as entry count or element size crosses the configured limit. You can inspect any live key's encoding with `OBJECT ENCODING <key>`.*

---

## 2. How the Dual Structure Works Together

Under the hood, Redis defines a large ZSET with three core C structures (simplified from `server.h` and `t_zset.c`):

```c
typedef struct zset {
    dict *dict;       /* member (sds) -> score (double) for O(1) lookup */
    zskiplist *zsl;   /* ordered by (score, member) for O(log N) rank/range */
} zset;

typedef struct zskiplistNode {
    sds ele;                          /* pointer to shared member string */
    double score;                     /* numeric sort key */
    struct zskiplistNode *backward;   /* level-0 reverse pointer (ZREVRANGE) */
    struct zskiplistLevel {
        struct zskiplistNode *forward; /* next node at this level */
        unsigned long span;            /* # of level-0 nodes skipped by this link */
    } level[];
} zskiplistNode;
```

Two design details here are worth highlighting:

1. **Shared Member Strings (No Duplication):** Both the `dict` entry and the `zskiplistNode` point to the **exact same SDS (`Simple Dynamic String`)** object in memory. Redis only stores the member bytes once; the dual structure only adds pointer and metadata overhead.
2. **Every Forward Pointer Carries a `span`:** Each skiplist level link stores `span`—the exact number of level-0 nodes jumped over by that pointer. Without `span`, computing a member's rank (`ZRANK` / `ZREVRANK`) would require an `O(N)` walk. With `span`, Redis simply sums the spans of the pointers it traverses during the `O(log N)` search path.

<div class="architecture-diagram" role="region" aria-label="Dual structure diagram showing how Redis dict and zskiplist share member strings to power a leaderboard" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    ZSET["zset: leaderboard:global<br/>length = 5"]

    subgraph DICT_BOX["Hash Table (dict) — O(1) member -> score"]
        direction TB
        H1["&quot;carol&quot; -> 1200"]
        H2["&quot;bob&quot; -> 1500"]
        H3["&quot;dave&quot; -> 2900"]
        H4["&quot;alice&quot; -> 4200"]
        H5["&quot;eve&quot; -> 5100"]
    end

    subgraph ZSL_BOX["Skiplist (zskiplist) — O(log N) ordered by (score, member)"]
        direction LR
        HEAD["HEAD<br/>levels: 3"]
        N1["1200 | carol"]
        N2["1500 | bob"]
        N3["2900 | dave"]
        N4["4200 | alice"]
        N5["5100 | eve<br/>(tail)"]

        HEAD -->|"L2 span=3"| N3
        N3 -->|"L2 span=2"| N5
        HEAD -->|"L1 span=1"| N1
        N1 -->|"L1 span=2"| N3
        N3 -->|"L1 span=1"| N4
        N4 -->|"L1 span=1"| N5
        N1 <-->|"L0 fwd / bwd"| N2
        N2 <-->|"L0 fwd / bwd"| N3
        N3 <-->|"L0 fwd / bwd"| N4
        N4 <-->|"L0 fwd / bwd"| N5
    end

    ZSET --> DICT_BOX
    ZSET --> ZSL_BOX
    H4 -. "shared SDS pointer<br/>(no string copy)" .-> N4

    classDef root fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef dict fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef zsl fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class ZSET root
    class H1,H2,H3,H4,H5 dict
    class HEAD,N1,N2,N3,N4,N5 zsl
```

</div>

*Diagram 2: A single `zset` owns both a `dict` and a `zskiplist`. Both structures reference the same underlying SDS member strings. Level-0 nodes form a doubly-linked list (`forward` + `backward`), while higher levels act as express lanes annotated with `span` counts.*

### Visualizing `span`-Based Rank Calculation

Look closely at how `span` makes `ZRANK` / `ZREVRANK` work in `O(log N)` without scanning every element:

```text
Level 2:  [HEAD] ----------------span=3----------------> [2900:dave] ---------span=2--------> [5100:eve]
            |                                                |                                    |
Level 1:  [HEAD] --span=1--> [1200:carol] ----span=2---> [2900:dave] --span=1--> [4200:alice] --> [5100:eve]
            |                     |                          |                        |           |
Level 0:  [HEAD] --1--> [1200:carol] <=1=> [1500:bob] <=1=> [2900:dave] <=1=> [4200:alice] <=1=> [5100:eve]
           rank 0            1                  2                3                 4               5 (tail)
```

Suppose we want `ZREVRANK leaderboard:global "alice"`:
1. **`dict` lookup (`O(1)`):** Look up `"alice"` -> `score = 4200`.
2. **`zskiplist` search (`O(log N)`):**
   - Start at `HEAD`, Level 2, `rank = 0`.
   - Next node is `2900:dave` (`2900 < 4200`), so jump to `dave` and add `span`: `rank = 0 + 3 = 3`.
   - Next at Level 2 is `5100:eve` (`5100 > 4200`), so drop to Level 1.
   - Next at Level 1 is `4200:alice` (exact match!), jump and add `span`: `rank = 3 + 1 = 4`.
3. **Convert to 0-based descending rank:** `zsl->length - rank = 5 - 4 = 1` (2nd place behind `"eve"`, who is rank `0`).

Notice why **neither structure could do this alone**: the skiplist is sorted by `(score, member)`, so without the hash table first giving us `alice -> 4200` in `O(1)`, we would not even know where to search in the skiplist!

---

## 3. Leaderboard Walkthrough: Tracing Every Command

Here is how the four core leaderboard commands coordinate between `dict` and `zskiplist`:

<div class="architecture-diagram" role="region" aria-label="Sequence diagram showing how ZSCORE, ZREVRANK, ZADD update, and ZREVRANGE coordinate between Redis dict and zskiplist" tabindex="0" markdown="1">

```mermaid
sequenceDiagram
    autonumber
    participant Client
    participant Engine as Redis ZSET Engine
    participant Dict as Hash Table (dict)
    participant ZSL as Skiplist (zskiplist)

    Note over Client,ZSL: 1. Point Score Lookup — ZSCORE leaderboard:global "alice"
    Client->>Engine: ZSCORE "alice"
    Engine->>Dict: dictFind("alice")
    Dict-->>Engine: 4200 (O(1))
    Engine-->>Client: "4200"

    Note over Client,ZSL: 2. Player Rank — ZREVRANK leaderboard:global "alice"
    Client->>Engine: ZREVRANK "alice"
    Engine->>Dict: dictFind("alice") -> score = 4200 (O(1))
    Engine->>ZSL: zslGetRank(4200, "alice") summing spans (O(log N))
    ZSL-->>Engine: 1-based asc rank = 4
    Engine-->>Client: length(5) - 4 = 1 (2nd place)

    Note over Client,ZSL: 3. Score Update — ZADD leaderboard:global 4850 "alice"
    Client->>Engine: ZADD 4850 "alice"
    Engine->>Dict: dictFind("alice") -> oldScore = 4200 (O(1))
    Engine->>Dict: Update value to 4850 (O(1))
    Engine->>ZSL: zslUpdateScore(4200, "alice", 4850)
    Note right of ZSL: Fast path: if still between<br/>prev & next, mutate score in-place!<br/>Else delete + re-insert in O(log N)
    ZSL-->>Engine: Updated
    Engine-->>Client: 0 (updated existing member)

    Note over Client,ZSL: 4. Top-K Page — ZREVRANGE leaderboard:global 0 9 WITHSCORES
    Client->>Engine: ZREVRANGE 0 9 WITHSCORES
    Engine->>ZSL: Start at zsl.tail (O(1)), walk backward ptrs (O(M))
    ZSL-->>Engine: Top 10 (member, score) pairs
    Engine-->>Client: Ranked leaderboard page
```

</div>

*Diagram 3: Every leaderboard operation routes to the exact structure(s) needed. Notice the `zslUpdateScore` fast path: if a score change does not cross a neighbor's score, Redis updates the node in place without unlinking or re-inserting it.*

### Command Complexity Cheat Sheet

| Command | Leaderboard Use | Structures Touched | Time Complexity |
| :--- | :--- | :--- | :--- |
| `ZSCORE key member` | Fetch a player's score | `dict` only | `O(1)` |
| `ZCARD key` | Total players on board | `zsl->length` / `dictSize` | `O(1)` |
| `ZADD key score member` | Insert or update a player's score | `dict` + `zskiplist` | `O(log N)` per member |
| `ZINCRBY key inc member` | Add points to a player | `dict` + `zskiplist` | `O(log N)` |
| `ZREVRANK key member` | Find a player's global rank | `dict` (`O(1)`) -> `zskiplist` (`O(log N)`) | `O(log N)` |
| `ZREVRANGE key start stop` | Fetch Top-K or paginated ranks | `zskiplist` (`span` jump + `backward` walk) | `O(log N + M)` |
| `ZRANGE key min max BYSCORE` | Players within a score bracket | `zskiplist` (search + `forward` walk) | `O(log N + M)` |
| `ZREM key member` | Remove a player | `dict` + `zskiplist` | `O(log N)` per member |

*(Where `N` is the cardinality of the ZSET and `M` is the number of elements returned.)*

---

## 4. How a Skip List Works Under the Hood (with Implementation)

A **skip list** is simply a sorted linked list with stacked "express lanes" built on top of it. It delivers **`O(log N)` search, insert, and delete**—matching balanced binary search trees without any tree rotations.

### 4.1 The Mental Model: Express Trains

A standard sorted linked list takes `O(N)` to search because you cannot jump to the middle like binary search on an array. A skip list fixes this by stacking sparser forward-pointer layers above the base list:

```text
L2 (Express):   HEAD ------------------------------> 50 ---------------> NIL
L1 (Medium):    HEAD ------------> 20 -------------> 50 -------> 70 ---> NIL
L0 (All nodes): HEAD -> 10 -> 15 -> 20 -> 30 -> 40 -> 50 -> 60 -> 70 -> NIL
```

- **`L0`** contains every element in sorted order.
- **`L1`** skips roughly half (at `p = 0.5`) or three-quarters (at `p = 0.25`, Redis's default) of the elements.
- **`L2`** and higher layers skip even larger spans of the list.

### 4.2 Search, Insert, and Delete Mechanics

**Search (e.g., find `40`):**
1. Start at the **top-left** (`HEAD` at `L2`).
2. **Move right** while the next node's key is `< 40`. At `L2`, the next node is `50` (`>= 40`), so stop.
3. **Drop down** to `L1`. Next is `20` (`< 40`), so jump to `20`. Next is `50` (`>= 40`), so stop.
4. **Drop down** to `L0`. Walk `20 -> 30 -> 40` and return the match.

You only ever move **right** or **down**, skipping large chunks of the list on the upper levels.

**Insert (e.g., insert `35`):**
1. **Search for `35`**, recording the last node visited on *each* level before dropping down in a small array `update[]`.
2. **Flip a weighted coin** to pick the new node's height:
   - Every node starts at height `1` (`L0`).
   - While `random() < p` (and height `< MAX_LEVEL`), increment the height and flip again.
3. **Splice pointers locally:** For each level `i` from `0` up to `newHeight - 1`, insert the new node immediately after `update[i]` (`newNode.forward[i] = update[i].forward[i]`, then `update[i].forward[i] = newNode`).

Because node heights are randomized, the express lanes stay **probabilistically balanced** without ever rotating or restructuring the whole list.

**Delete:**
Run the exact same search to populate `update[]`, verify the target exists at `L0`, and relink `update[i].forward[i] = target.forward[i]` on every level where `target` appears.

### 4.3 Minimal Working Implementation (C#)

Here is a complete, ~80-line skip list in C# using Redis's promotion probability (`P = 0.25`) so you can see the exact `update[]` pointer wiring for `Search`, `Insert`, `Delete`, and `RangeScan`:

```csharp
using System;
using System.Collections.Generic;

public class SkipList
{
    private const int MaxLevel = 32;
    private const double P = 0.25; // Redis default: ~1.33 avg forward pointers/node

    private sealed class Node(int key, int level)
    {
        public int Key { get; } = key;
        public Node?[] Forward { get; } = new Node?[level];
    }

    private readonly Node _head = new(int.MinValue, MaxLevel);
    private int _currentLevel = 1;

    private static int RandomLevel()
    {
        int lvl = 1;
        while (lvl < MaxLevel && Random.Shared.NextDouble() < P)
            lvl++;
        return lvl;
    }

    public bool Search(int target)
    {
        var cur = _head;
        for (int i = _currentLevel - 1; i >= 0; i--)
        {
            while (cur.Forward[i] is { } next && next.Key < target)
                cur = next;
        }
        return cur.Forward[0]?.Key == target;
    }

    public void Insert(int key)
    {
        var update = new Node[MaxLevel];
        var cur = _head;

        // 1. Search top-down and record predecessors at every level
        for (int i = _currentLevel - 1; i >= 0; i--)
        {
            while (cur.Forward[i] is { } next && next.Key < key)
                cur = next;
            update[i] = cur;
        }

        // Ignore duplicates (or update value in a key-value map)
        if (cur.Forward[0]?.Key == key) return;

        // 2. Choose randomized height and initialize any newly opened levels
        int newLevel = RandomLevel();
        if (newLevel > _currentLevel)
        {
            for (int i = _currentLevel; i < newLevel; i++)
                update[i] = _head;
            _currentLevel = newLevel;
        }

        // 3. Splice the new node into levels 0 .. newLevel-1
        var node = new Node(key, newLevel);
        for (int i = 0; i < newLevel; i++)
        {
            node.Forward[i] = update[i].Forward[i];
            update[i].Forward[i] = node;
        }
    }

    public bool Delete(int key)
    {
        var update = new Node[MaxLevel];
        var cur = _head;

        for (int i = _currentLevel - 1; i >= 0; i--)
        {
            while (cur.Forward[i] is { } next && next.Key < key)
                cur = next;
            update[i] = cur;
        }

        var target = cur.Forward[0];
        if (target is null || target.Key != key) return false;

        for (int i = 0; i < _currentLevel; i++)
        {
            if (update[i].Forward[i] != target) break;
            update[i].Forward[i] = target.Forward[i];
        }

        while (_currentLevel > 1 && _head.Forward[_currentLevel - 1] is null)
            _currentLevel--;

        return true;
    }

    public List<int> RangeScan(int minKey, int maxKey)
    {
        var cur = _head;
        for (int i = _currentLevel - 1; i >= 0; i--)
        {
            while (cur.Forward[i] is { } next && next.Key < minKey)
                cur = next;
        }

        var result = new List<int>();
        for (cur = cur.Forward[0]; cur is not null && cur.Key <= maxKey; cur = cur.Forward[0])
            result.Add(cur.Key); // O(M) sequential level-0 pointer walk

        return result;
    }
}
```

To turn this into Redis's `zskiplist`, you only need three additions: sort by `(score, member)` instead of `int key`, add a level-0 `backward` pointer for `ZREVRANGE`, and maintain a `span` integer alongside each `Forward[i]` pointer so `ZRANK` / `ZREVRANK` can sum skipped nodes in `O(log N)`.

---

## 5. Why Systems Like Redis and RocksDB Choose a Skiplist Over Balanced Trees

Both skiplists and balanced binary search trees (such as Red-Black or AVL trees) provide `O(log N)` search, insert, and delete. Systems like Redis and RocksDB choose skip lists for four concrete engineering reasons:

1. **Trivial, Cache-Friendly Range Scans (`ZRANGE` / `ZREVRANGE`):**
   Once Redis locates the starting node in `O(log N)`, returning `M` consecutive elements simply walks the **level-0 `forward` (or `backward`) linked pointers** in a tight loop—no stateful in-order tree traversal, no stack frames, and no parent backtracking.
2. **No Rebalancing or Tree Rotations (Simpler Rank Maintenance):**
   Inserting into a Red-Black tree can trigger cascading rotations up the tree—and maintaining subtree sizes for `O(log N)` rank queries complicates every rotation. A skiplist assigns each new node's height probabilistically (`p = 0.25`, max level `32`) and only updates local `forward` pointers and `span` values along the search path.
3. **Much Easier Concurrency (Lock-Free Reads / Writes):**
   Because updates are localized and never restructure unrelated subtrees, implementing lock-free reads and concurrent writes using atomic pointers / CAS (as in **RocksDB's MemTable**) is dramatically simpler than building a lock-free balanced tree.
4. **Leaner Pointer Overhead & Simpler Code:**
   With promotion probability `p = 0.25`, the expected number of forward pointers per node is:
   ```text
   E[pointers] = 1 / (1 - 0.25) = 1.333...   (at p = 0.5, it is 2.0 pointers/node)
   ```
   A Red-Black tree requires **2 child pointers** per node (plus color bits and often a parent pointer and subtree-size field for rank queries). A complete, bug-free skiplist is also ~100–200 lines of straightforward code.

### The Trade-offs

- **Theoretical `O(N)` worst-case:** If the PRNG somehow rolled height `1` for a million consecutive inserts, the skip list would degrade into a plain linked list. In practice, the probability of severe imbalance is astronomically small.
- **Per-node pointer overhead:** Every node allocates a `forward[]` array, which is still more heap-fragmented than packing keys into contiguous B+ tree pages.

| Engineering Trade-off | Redis Skiplist (`p = 0.25`) | Balanced BST (Red-Black / AVL) |
| :--- | :--- | :--- |
| **Point Search / Insert / Delete** | `O(log N)` expected (`O(N)` theoretical worst-case) | `O(log N)` worst-case |
| **Range Scan (`ZRANGE`)** | Walk level-0 `forward`/`backward` pointers | Stateful in-order traversal / parent backtracking |
| **Rebalancing Mechanism** | Probabilistic height; local pointer rewrites | Global tree rotations + color/height fixes |
| **Lock-Free Concurrency** | Straightforward (localized CAS updates) | Complex (rotations touch multiple levels) |
| **Rank Queries (`ZRANK`)** | Sum `span` on forward links | Maintain subtree counts across every rotation |
| **Average Forward/Child Pointers** | **~1.33** forward pointers (+ 1 `backward` ptr) | **2** child pointers (+ parent + color/balance) |
| **Implementation Complexity** | ~80–200 lines of straightforward code | Significantly more complex edge cases |

> **Evolution Note (Valkey 9.2):** While classic Redis uses a skiplist for large ZSETs, **Valkey 9.2** introduced **B+ trees** for large sorted sets. Packing multiple sorted keys into contiguous B+ tree leaf nodes improves CPU cache locality and reduces pointer overhead even further compared to per-element heap-allocated skiplist nodes.

---

## 6. Four Production Use Cases Powered by ZSETs

Because `range queries`, `ranking`, and `O(1) score lookups` are such versatile primitives, ZSETs power four major production patterns:

<div class="architecture-diagram" role="region" aria-label="Four production use cases powered by Redis ZSET primitives" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    ZSET["Redis ZSET<br/>O(1) score lookup<br/>O(log N) rank & range"]
    ZSET --> LB["1. Real-Time Leaderboards<br/>score = points<br/>ZADD, ZREVRANGE, ZREVRANK"]
    ZSET --> RL["2. Sliding-Window Rate Limiter<br/>score = timestamp_ms<br/>ZREMRANGEBYSCORE + ZCARD + ZADD"]
    ZSET --> DS["3. Delayed Task Scheduler<br/>score = execute_at_epoch<br/>ZRANGE BYSCORE + ZREM"]
    ZSET --> GEO["4. Geospatial Index<br/>score = 52-bit Geohash<br/>GEOADD, GEOSEARCH"]

    classDef core fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef use fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class ZSET core
    class LB,RL,DS,GEO use
```

</div>

*Diagram 4: Different choices of what the numeric `score` represents unlock four completely different distributed-systems building blocks.*

### 6.1 Real-Time Leaderboards & Scaling to 100M+ Users

For a standard live gaming or analytics leaderboard:

```redis
# Update player scores
ZADD leaderboard:global 4200 "alice" 5100 "eve" 2900 "dave"

# Top 10 players (highest score first)
ZREVRANGE leaderboard:global 0 9 WITHSCORES

# Single player's score in O(1) and rank in O(log N)
ZSCORE leaderboard:global "alice"
ZREVRANK leaderboard:global "alice"

# Players immediately around Alice (ranks 0..2 if Alice is rank 1)
ZREVRANGE leaderboard:global 0 2 WITHSCORES
```

**Scaling past 100M users:** A single 100M-member ZSET would consume tens of gigabytes of RAM on a single Redis shard and become a severe bottleneck. At that scale, teams combine two techniques:
- **Partitioning:** Shard leaderboards by region, league, or tier (e.g., `leaderboard:na:diamond`).
- **Two-tier Hybrid Ranking:** Keep an **exact ZSET only for the Top 10,000** players, while bucketing everyone else into **coarse score histograms** (e.g., 100-point buckets in a Redis Hash or counters) to compute approximate percentile ranks (like *"Top 1% / 99th percentile"*) in `O(1)` memory.

### 6.2 Exact Sliding-Window Rate Limiters (vs. Lua Token Bucket)

Paired with an atomic **Lua script**, a ZSET implements an exact **Sliding Window Log** rate limiter:

```lua
-- KEYS[1] = rate_limit:<user_id>
-- ARGV[1] = now_ms, ARGV[2] = window_ms, ARGV[3] = limit, ARGV[4] = unique_req_id
local key    = KEYS[1]
local now    = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit  = tonumber(ARGV[3])
local req_id = ARGV[4]

-- 1. Prune timestamps outside the rolling window
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)

-- 2. Check current request count inside the window
local current = redis.call('ZCARD', key)
if current >= limit then
    return 0 -- Reject (429 Too Many Requests)
end

-- 3. Record this request and refresh TTL
redis.call('ZADD', key, now, req_id)
redis.call('PEXPIRE', key, window)
return 1 -- Allow
```

- **Why teams like it:** Unlike a Fixed Window (`INCR` + `EXPIRE`), a Sliding Window Log prevents **2× burst traffic** across window boundaries (e.g., 100 requests at `00:59` + 100 requests at `01:01`).
- **The Memory Trade-off:** Because it stores **one ZSET member per request**, memory grows as `O(limit)` per user. At low limits (e.g., 60 req/min), it is tiny and exact. At high limits (e.g., **50,000 req/min across 10,000 tenants** = 500M entries), RAM explodes. For high-throughput limits, prefer a **Token Bucket** stored in a Redis Hash (`tokens` + `last_refill_ts`) via Lua, which uses **`O(1)` memory per tenant**.

### 6.3 Delayed Task Schedulers

Using the scheduled execution Unix timestamp (`execute_at_ms`) as the score turns a ZSET into a lightweight distributed delay queue:

```redis
# Schedule a job to run 30 seconds from now
ZADD delayed:jobs 1765145430000 "job:email:98123"
```

Worker processes periodically run an atomic Lua script that fetches due tasks with `ZRANGE delayed:jobs 0 <now_ms> BYSCORE LIMIT 0 50`, removes the claimed IDs with `ZREM`, and hands them off to execution workers (or pushes them onto a Redis Stream / List for reliable processing).

### 6.4 Geospatial Indexing & Radius Queries (`GEOSEARCH`)

Redis **Geospatial** commands (`GEOADD`, `GEODIST`, `GEOSEARCH`) do not introduce a separate data structure at all—under the hood, a Geo index is literally a **ZSET**.

When you call `GEOADD stores -122.3321 47.6062 "seattle-hq"`, Redis interleaves the longitude and latitude bits into a **52-bit Geohash integer** and stores it as the ZSET's `double` score. Nearby geographic coordinates share common Geohash prefixes, so `GEOSEARCH` computes the relevant Geohash bounding boxes and runs fast `O(log N + M)` ZSET score-range scans to return nearby locations.

---

## 7. Operational Gotchas at Scale

Even with `O(log N)` operations, ZSETs can cause serious production incidents if unmanaged:

1. **Big Key Hazards (> 100,000 elements):**
   A single massive ZSET lives on **one Redis Cluster hash slot** (and therefore one shard), causing memory skew and hot-key CPU saturation. Worse, deleting a large ZSET synchronously with `DEL` blocks Redis's single main event loop while freeing hundreds of thousands of skiplist nodes and dict entries, causing latency spikes across all clients.
   - **Safe deletion:** Always use **`UNLINK`** instead of `DEL` on large keys. `UNLINK` unlinks the key from the keyspace immediately in `O(1)` and frees the underlying memory asynchronously on a background `bio` lazyfree thread.
   - **Safe iteration:** Never run `ZRANGE key 0 -1` on an unbounded ZSET in production. Use cursor-based **`ZSCAN key cursor COUNT 100`** to iterate incrementally without stalling the server.
2. **IEEE-754 Score Precision Limit (`2^53`):**
   ZSET scores are stored as 64-bit IEEE-754 doubles, which represent integers **exactly only up to `2^53` (`9,007,199,254,740,992`)**. If you pack composite values into a score—such as `(points << 32) | (MAX_TS - timestamp)` for timestamp-based tie-breaking—stay strictly within 53 bits or you will silently lose precision and mis-order ties.
3. **Inspecting Memory & Encodings in Production:**
   Use `OBJECT ENCODING <key>` to verify whether small keys are staying in `listpack`, and `MEMORY USAGE <key> SAMPLES 5` to estimate per-key RAM footprint before a key grows into a Big Key.

---

## Key Takeaways

- **Small ZSETs (`<= 128` entries and `<= 64` bytes/member)** live in a contiguous **`listpack`** for L1/L2 cache locality and low memory overhead.
- **Large ZSETs** transparently upgrade to a **dual structure (`dict` + `zskiplist`)** sharing the same SDS member strings: the `dict` provides `O(1)` score lookups (`ZSCORE`), while the `zskiplist` with per-link **`span`** counts delivers `O(log N)` ranking (`ZREVRANK`) and `O(log N + M)` range scans (`ZREVRANGE`).
- **Skiplists beat balanced trees** in Redis because level-0 linked pointers make range scans trivial, probabilistic height (`p = 0.25`) avoids tree rotations, and nodes average only **~1.33 forward pointers**.
- **At scale**, watch for Big Keys (`> 100k` entries): use `UNLINK` instead of `DEL`, `ZSCAN` instead of unbounded `ZRANGE`, and prefer a Hash-based Lua Token Bucket (`O(1)` memory) over a ZSET Sliding Window Log (`O(limit)` memory) when per-tenant rate limits are high.

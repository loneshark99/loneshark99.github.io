---
layout: post
title: "Designing Distributed Rate Limiters with Redis: From Simple Counters to Atomic Lua Scripts"
description: "A practical breakdown of the four core rate-limiting algorithms (Fixed Window, Leaky Bucket, Token Bucket, and Sliding Window Log & Counter), their memory and burst tradeoffs, and why short O(1) Redis Lua scripts are essential for production atomicity."
date: 2026-12-07 23:16:00 -0800
categories: [databases, system-design]
tags: [redis, rate-limiting, lua, system-design, distributed-systems, interview-prep]
---

# Designing Distributed Rate Limiters with Redis: From Simple Counters to Atomic Lua Scripts

Rate limiting is one of the first lines of defense in any distributed system. Whether you are protecting an API from accidental retry storms, preventing scraping, or shielding a downstream database from overload, you need a fast, reliable way to decide whether to allow or reject incoming requests.

Because rate limiting happens on the hot path of every request, **Redis** is the industry-standard datastore for the job. However, choosing the right algorithm—and implementing it safely under high concurrency—comes with important tradeoffs.

Below is a breakdown of the four core rate-limiting algorithms, ordered from easiest to hardest, followed by why **Redis Lua scripts** are the secret sauce that makes them safe in production.

---

## 1. Fixed Window Counter (The Easiest)

The Fixed Window algorithm is the simplest way to build a rate limiter. Time is divided into rigid, non-overlapping buckets—for example, one-minute intervals like `10:00`, `10:01`, and `10:02`.

### How It Works

Each user gets a single integer counter for the current time bucket. When a request arrives:

1. Increment the counter for the current bucket (`INCR rate:user42:10:00`).
2. If it is a new bucket, set a TTL so Redis cleans it up automatically (`EXPIRE rate:user42:10:00 60`).
3. If the counter exceeds the limit, reject the request with `429 Too Many Requests`.

### The Tradeoff: Boundary Bursts

- **Pros:** Extremely simple and `O(1)` memory—just one integer per user, regardless of whether the limit is 10 or 100,000 requests per minute.
- **Cons:** It suffers from **boundary bursts**. Suppose your limit is 100 requests per minute. A user can send 100 requests at `10:00:59` and another 100 requests at `10:01:00`. Neither bucket broke the rule, yet your backend just absorbed **200 requests in 2 seconds**—double your intended limit.

**Best for:** Simple, non-critical limits where occasional 2× traffic spikes at window edges are acceptable.

---

## 2. Leaky Bucket (Smoothing the Flow)

Imagine a bucket with a small hole at the bottom. Water (requests) can pour in at any speed, but it only leaks out of the hole at a strictly constant rate. If the bucket overflows, the excess water is dropped.

### How It Works

Incoming requests are placed into a bounded FIFO queue (or tracked mathematically via a single timestamp using an algorithm like **GCRA**). A worker or timer drains requests from the queue at a fixed rate `R`. If a request arrives when the queue is full (size `B`), it is rejected immediately.

### The Tradeoff

- **Pros:** Guarantees a completely flat, predictable outflow rate. Downstream services never see sudden traffic spikes.
- **Cons:** It does not handle legitimate short bursts well. Even if your system has been idle for an hour, a sudden burst of requests is still forced to wait in line or get dropped if it exceeds the bucket capacity.

**Best for:** Protecting fragile downstream systems (like legacy databases or third-party payment processors) that require a steady, constant request rate.

---

## 3. Token Bucket (The API Standard)

The Token Bucket flips the Leaky Bucket metaphor around and is the most popular algorithm for public APIs (used by **AWS API Gateway** and **Stripe**).

### How It Works

Each user has a bucket that holds up to `B` tokens:

1. Tokens are added to the bucket at a steady refill rate `R` (e.g., 10 tokens per second), up to the maximum capacity `B`.
2. Each incoming request consumes 1 token.
3. If the bucket has at least 1 token, the request is allowed. If it is empty, the request is rejected.

In Redis, you don't actually run a background timer to refill tokens. Instead, you store two fields in a Hash (`tokens` and `last_refill_timestamp`) and **lazily calculate** how many tokens should have been added since the last request arrived.

### The Tradeoff

- **Pros:** `O(1)` memory and allows **controlled bursts**. If a user has been idle and their bucket is full, they can fire off a quick burst of `B` requests immediately, then settle into the steady rate `R`.
- **Cons:** Requires tuning two parameters—bucket size (`B`) and refill rate (`R`)—which can be tricky to get right for every endpoint.

**Best for:** General-purpose APIs where short bursts of user activity are normal and desirable.

---

## 4. Sliding Window: Log & Counter (The Most Accurate)

To eliminate the boundary bursts of Fixed Window without changing the mental model of *"N requests per minute,"* we use a Sliding Window. There are two ways to build it:

### A. Sliding Window Log (Exact, High Memory)

Instead of a single counter, Redis stores the exact timestamp of every request in a Sorted Set (`ZSET`). When a new request arrives:

1. Remove all timestamps older than `now - window` (`ZREMRANGEBYSCORE`).
2. Count the remaining entries (`ZCARD`).
3. If `count < limit`, allow the request and add the new timestamp (`ZADD`).

**Tradeoff:** 100% accurate with zero boundary bursts, but costs `O(N)` memory because it stores every request in the window. Great for low-volume, high-security limits (e.g., 5 login attempts per 15 minutes), but too expensive for high-QPS APIs.

### B. Sliding Window Counter (The Production Hybrid)

To get the accuracy of a sliding window at `O(1)` memory, you store just **two integer counters** per user: the previous window's count and the current window's count.

When a request arrives, you compute a weighted average based on how far you are into the current window:

```text
Estimated Count = (prev_count × overlap_percentage) + curr_count
```

For example, if the limit is 100/minute, the previous minute had 80 requests, the current minute has 30, and you are 15 seconds (25%) into the current minute, the rolling 60-second window overlaps 75% of the previous minute:

```text
Estimated Count = (80 × 0.75) + 30 = 90
```

Since `90 < 100`, the request is allowed. While this is an approximation (assuming requests in the previous window were evenly distributed), real-world benchmarks show an error rate of roughly **0.003%**, making it a favorite for high-scale distributed systems like **Cloudflare**.

---

## Quick Comparison

| Algorithm | Memory | Burst Handling | Redis Structure |
| :--- | :--- | :--- | :--- |
| **Fixed Window** | `O(1)` | Allows 2× boundary bursts | String (`INCR`) |
| **Leaky Bucket** | `O(B)` or `O(1)` | No bursts (flat outflow) | List or Timestamp |
| **Token Bucket** | `O(1)` | Controlled bursts up to `B` | Hash (`tokens`, `last_refill`) |
| **Sliding Window Log** | `O(N)` | Zero boundary bursts | Sorted Set (`ZSET`) |
| **Sliding Window Counter** | `O(1)` | Smooths boundary bursts | 2 String Counters |

---

## Why Redis Lua Scripts Are Essential

If you try to implement Token Bucket or Sliding Window by sending separate Redis commands from your application code, you will immediately hit a **race condition**.

Consider a Sliding Window Log with a limit of 5 requests/minute, currently at 4 requests. If two concurrent requests (**A** and **B**) arrive at the same millisecond:

1. Request A runs `ZCARD` → gets `4` (allowed).
2. Request B runs `ZCARD` → also gets `4` (because A hasn't written yet).
3. Both requests run `ZADD` → count is now `6`, breaking the limit.

<div class="architecture-diagram" role="region" aria-label="Sequence diagram comparing separate Redis commands race condition against an atomic Lua script" tabindex="0" markdown="1">

```mermaid
sequenceDiagram
    participant A as Request A
    participant B as Request B
    participant R as Redis (count = 4, limit = 5)

    rect rgb(254, 226, 226)
        Note over A,R: Separate Commands (Race Condition -> Limit Broken!)
        A->>R: ZCARD -> returns 4 (< 5, OK)
        B->>R: ZCARD -> returns 4 (< 5, OK)
        A->>R: ZADD -> count becomes 5
        B->>R: ZADD -> count becomes 6 (OVER LIMIT!)
    end

    rect rgb(220, 252, 231)
        Note over A,R: Atomic Lua Script (EVALSHA -> Safe!)
        A->>R: EVALSHA (prune + ZCARD + ZADD) -> 4 -> 5 (Allowed)
        B->>R: EVALSHA (prune + ZCARD + ZADD) -> 5 >= 5 (429 Rejected)
    end
```

</div>

Even Redis `MULTI`/`EXEC` transactions cannot solve this cleanly, because `MULTI`/`EXEC` queues commands blindly—it cannot run conditional logic like *"only `ZADD` if `ZCARD < limit`."*

### What a Lua Script Guarantees

When you package your rate-limiter logic into a Redis Lua script (`EVAL` / `EVALSHA`), Redis gives you three major guarantees:

1. **Strict Atomicity:** Redis executes the entire Lua script as a single, indivisible command. No other client command can interleave between your read, your `if` check, and your write.
2. **Server-Side Branching:** You can inspect the result of `GET` or `ZCARD` right inside Redis and decide whether to increment or reject on the spot.
3. **Single Network Round-Trip:** Instead of 3 or 4 back-and-forth network calls per request, the entire check-and-update happens in one round-trip.

### The Golden Rule: Never Write Long-Running Lua Scripts

That strict atomicity comes with a critical architectural constraint: **Redis executes commands on a single main thread.**

Because no other command can run while a Lua script is executing, a slow Lua script blocks the entire Redis server for every other client.

- A fast, `O(1)` rate-limiter script (doing two `GET`s, some math, and an `INCR`) finishes in **microseconds** and is completely safe.
- A long-running script (like looping over thousands of keys or scanning large collections) will **freeze Redis**, causing latency spikes and timeouts across your entire application.

If a script runs past `lua-time-limit` (5 seconds by default), Redis won't even kill it automatically—because aborting mid-script could leave data half-written. Instead, Redis enters a `BUSY` state and rejects all other clients until the script finishes or an operator intervenes with `SCRIPT KILL` (for read-only scripts) or `SHUTDOWN NOSAVE` (if writes already occurred).

Keep your Lua scripts **short, deterministic, and `O(1)`**—and you get the best of both worlds: ironclad atomicity without sacrificing Redis's sub-millisecond speed.

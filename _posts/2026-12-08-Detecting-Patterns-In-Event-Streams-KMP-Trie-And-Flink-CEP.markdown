---
layout: post
title: "Detecting Patterns in Event Streams: Coding Rounds (KMP, Reversed Trie, Rolling Hash) to Apache Flink CEP"
description: "How to detect patterns like 'aabbcc' or fraud sequences in an unbounded event stream—covering KMP, Reversed Trie (LC 1032), Rabin-Karp rolling hash in C#, and stateful Apache Flink CEP in Java with Mermaid diagrams."
date: 2026-12-08 20:10:00 -0800
categories: [algorithms, distributed-systems]
tags: [streaming, kmp, trie, apache-flink, flink-cep, csharp, java, algorithms, system-design, interview-prep]
---

# Detecting Patterns in Event Streams: Coding Rounds to Apache Flink CEP

Suppose an unbounded stream of events arrives one by one—`a, b, a, a, b, b, c, c, ...`—and you need to fire an alert the exact instant the sequence **`aabbcc`** occurs.

In a static string, you can index freely and backtrack. In an **event stream**, you cannot store the entire history in RAM, and you cannot rewind. You need **bounded memory**, **`O(1)` (or low-constant) work per event**, and—in distributed production systems—support for **noise events, per-user partitioning, time windows, and crash recovery**.

This guide walks through **both sides** of how this question shows up in interviews:
1. **Coding Rounds (C#):** KMP, Reversed Trie (*LeetCode 1032*), and Rabin–Karp Rolling Hash.
2. **System Design & Production (Java / Apache Flink CEP):** Stateful NFA pattern matching with event-time windows, watermarks, and checkpointing.

---

## 1. Choosing the Right Approach

<div class="architecture-diagram" role="region" aria-label="Decision flowchart for choosing KMP, Reversed Trie, Rabin-Karp, Aho-Corasick, or Apache Flink CEP for stream pattern detection" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TD
    Q1{"Do you need gaps between events,<br/>predicates, or time windows<br/>(e.g., within 5 minutes)?"}
    Q2{"Matching ONE pattern<br/>or MANY patterns?"}
    Q3{"Need guaranteed O(1) amortized<br/>with zero hash collisions?"}

    CEP["Apache Flink CEP / NFA<br/>Keyed state + Watermarks + within(TTL)"]
    TRIE["Reversed Trie + Ring Buffer (LC 1032)<br/>or Aho-Corasick Automaton"]
    KMP["KMP Stream Matcher<br/>LPS table + single state int"]
    RK["Rabin-Karp Rolling Hash<br/>O(1) hash update + ring buffer"]

    Q1 -->|Yes| CEP
    Q1 -->|"No (strictly contiguous)"| Q2
    Q2 -->|"Many patterns"| TRIE
    Q2 -->|"One pattern"| Q3
    Q3 -->|Yes| KMP
    Q3 -->|"Simpler whiteboard code"| RK

    classDef choice fill:#f3f4f6,stroke:#4b5563,color:#111827
    classDef code fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef prod fill:#dcfce7,stroke:#16a34a,color:#14532d
    class Q1,Q2,Q3 choice
    class KMP,RK,TRIE code
    class CEP prod
```

</div>

*Diagram 1: Exact contiguous patterns fit classic automata/hashing algorithms; real-world business rules with noise and time windows belong in a stateful CEP engine.*

| Approach | Pattern Scope | Time per Event | Memory | Best Interview Context |
| :--- | :--- | :--- | :--- | :--- |
| **KMP (LPS Table)** | 1 contiguous pattern | `O(1)` amortized | `O(M)` | Explaining zero-backtracking streaming |
| **Rabin–Karp Rolling Hash** | 1 fixed-length contiguous pattern | `O(1)` average | `O(M)` | Fast, clean whiteboard coding |
| **Reversed Trie + Ring Buffer** | Many contiguous patterns | `O(maxLen)` | `O(sum of lengths)` | **LC 1032 (*Stream of Characters*)** |
| **Aho–Corasick** | Thousands of patterns at once | `O(1)` + matches | `O(sum of lengths)` | Mention as Trie + KMP optimization |
| **Apache Flink CEP (NFA)** | Gaps, predicates, time windows, per-key | `O(active partial matches)` | Bounded by `within()` TTL | **System Design** (fraud, alerting, IoT) |

---

## 2. Coding Rounds (C#)

### 2.1 KMP (Knuth–Morris–Pratt) Stream Matcher

Naive matching (`O(N × M)`) rewinds the input pointer on every mismatch. **KMP** never rewinds the stream because it precomputes an **LPS** (*Longest Proper Prefix which is also a Suffix*) table for the pattern:

```text
Index:     0   1   2   3   4
Pattern:   a   b   a   b   c
LPS:       0   0   1   2   0
                       ^
  After matching "abab", if the next event is 'a' instead of 'c':
  we already know the last 2 chars are "ab", which matches the start of "ababc".
  Jump state straight to LPS[3] = 2 -> zero backtracking!
```

Here is a complete streaming KMP matcher in C# that consumes one event at a time via `OnEvent(char e)`:

```csharp
public class KmpStreamMatcher
{
    private readonly string _pattern;
    private readonly int[] _lps;
    private int _state = 0; // Number of pattern characters currently matched

    public KmpStreamMatcher(string pattern)
    {
        _pattern = pattern;
        _lps = new int[pattern.Length];

        // Precompute LPS table in O(M)
        for (int i = 1, len = 0; i < pattern.Length; )
        {
            if (pattern[i] == pattern[len])
                _lps[i++] = ++len;
            else if (len > 0)
                len = _lps[len - 1];
            else
                _lps[i++] = 0;
        }
    }

    // Returns true the exact instant the stream ends with _pattern (e.g. "aabbcc")
    public bool OnEvent(char e)
    {
        while (_state > 0 && e != _pattern[_state])
            _state = _lps[_state - 1];

        if (e == _pattern[_state])
            _state++;

        if (_state == _pattern.Length)
        {
            _state = _lps[_state - 1]; // Reset via LPS to catch overlapping matches
            return true;
        }

        return false;
    }
}
```

*Time:* `O(M)` preprocessing, `O(1)` amortized per event | *Space:* `O(M)`.

---

### 2.2 Reversed Trie + Ring Buffer (*LeetCode 1032: Stream of Characters*)

In coding interviews, this is **much more common** than writing KMP from scratch. You are given a list of target words/patterns (e.g., `["aabbcc", "bcc", "xyz"]`) and must return `true` if **any** pattern matches a suffix of the stream so far.

**The Trick:** Insert every pattern **in reverse** into a Trie (`"aabbcc"` → `c -> c -> b -> b -> a -> a`). Maintain a bounded ring buffer of only the last `maxLen` stream events. On each new event, walk **backward** through the buffer down the Trie!

<div class="architecture-diagram" role="region" aria-label="Reversed Trie diagram for matching multiple stream suffixes like aabbcc and bcc" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    ROOT(("Root")) --> C1["c"] --> C2["c"] --> B1["b (END: bcc)"] --> B2["b"] --> A1["a"] --> A2["a (END: aabbcc)"]
    ROOT --> Z["z"] --> Y["y"] --> X["x (END: xyz)"]

    classDef endnode fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef node fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class C1,C2,B2,A1,Z,Y node
    class B1,A2,X endnode
```

</div>

*Diagram 2: Reversing the patterns turns "does any pattern match the end of the stream?" into a single top-down Trie lookup starting from the newest event.*

```csharp
public class StreamChecker
{
    private sealed class TrieNode
    {
        public TrieNode?[] Children { get; } = new TrieNode?[26];
        public bool IsEnd { get; set; }
    }

    private readonly TrieNode _root = new();
    private readonly char[] _ringBuffer;
    private readonly int _maxLen;
    private int _writePos = 0;
    private int _count = 0;

    public StreamChecker(string[] words)
    {
        foreach (string w in words)
        {
            _maxLen = Math.Max(_maxLen, w.Length);
            var cur = _root;
            // Insert each pattern IN REVERSE
            for (int i = w.Length - 1; i >= 0; i--)
            {
                int idx = w[i] - 'a';
                cur.Children[idx] ??= new TrieNode();
                cur = cur.Children[idx]!;
            }
            cur.IsEnd = true;
        }
        _ringBuffer = new char[_maxLen];
    }

    public bool Query(char letter)
    {
        // Append to O(maxLen) circular buffer (bounded memory!)
        _ringBuffer[_writePos] = letter;
        _writePos = (_writePos + 1) % _maxLen;
        if (_count < _maxLen) _count++;

        // Walk backward from most recent char down the reversed Trie
        var cur = _root;
        for (int step = 1; step <= _count; step++)
        {
            int pos = (_writePos - step + _maxLen) % _maxLen;
            int idx = _ringBuffer[pos] - 'a';
            if (cur.Children[idx] is null) return false;

            cur = cur.Children[idx]!;
            if (cur.IsEnd) return true;
        }
        return false;
    }
}
```

*Time:* `O(maxLen)` per event | *Space:* `O(total pattern chars + maxLen)`.
*(Follow-up bonus: if the interviewer asks how to drop `O(maxLen)` to `O(1)` per event for thousands of patterns, mention **Aho–Corasick**, which adds KMP-style failure links to a forward Trie.)*

---

### 2.3 Rabin–Karp Rolling Hash (Simplest Whiteboard `O(1)` Matcher)

If you only need to match a single fixed-length contiguous pattern like `"aabbcc"` and want something easier to derive than KMP's LPS loop, maintain a rolling polynomial hash over a ring buffer of length `M`:

```csharp
public class RollingHashStreamMatcher
{
    private const long Base = 31;
    private const long Mod = 1_000_000_007;

    private readonly string _pattern;
    private readonly char[] _window;
    private readonly long _targetHash;
    private readonly long _highestPow = 1; // Base^(M-1) % Mod
    private long _currentHash = 0;
    private int _pos = 0;
    private int _seen = 0;

    public RollingHashStreamMatcher(string pattern)
    {
        _pattern = pattern;
        _window = new char[pattern.Length];

        for (int i = 0; i < pattern.Length; i++)
        {
            _targetHash = (_targetHash * Base + pattern[i]) % Mod;
            if (i > 0) _highestPow = (_highestPow * Base) % Mod;
        }
    }

    public bool OnEvent(char e)
    {
        int m = _pattern.Length;
        if (_seen >= m)
        {
            // Evict the oldest character leaving the window in O(1)
            char outgoing = _window[_pos];
            _currentHash = (_currentHash - outgoing * _highestPow % Mod + Mod) % Mod;
        }

        _window[_pos] = e;
        _pos = (_pos + 1) % m;
        _seen++;

        _currentHash = (_currentHash * Base + e) % Mod;

        if (_seen < m || _currentHash != _targetHash)
            return false;

        // Verify exact chars on hash match to eliminate false-positive collisions
        for (int i = 0; i < m; i++)
        {
            if (_window[(_pos + i) % m] != _pattern[i]) return false;
        }
        return true;
    }
}
```

---

## 3. Production & System Design: Apache Flink CEP (Java)

In real distributed systems (fraud detection, IoT alerting, clickstream funnels), KMP and Tries fall short because:
1. **Streams are noisy:** A user rarely emits `login_fail, login_fail, transfer` back-to-back with nothing in between—there are `page_view` and `heartbeat` events interleaved.
2. **Patterns are keyed per entity:** You want to match `aabbcc` **per `userId`**, across millions of concurrent users partitioned over parallel Flink subtasks (see [Flink TaskManagers, Slots, and Parallelism]({% post_url 2026-12-05-Flink-TaskManagers-Slots-Subtasks-And-Parallelism %})).
3. **Events arrive out of order and require time bounds:** *"Match within 5 minutes of event time"*, with partial matches automatically evicted so state never grows unbounded.
4. **Crash recovery matters:** If a worker restarts, partial matches in flight must survive via [Flink Checkpoints]({% post_url 2026-12-05-Flink-Checkpoint-Failures-And-Job-Restarts %}).

**Apache Flink CEP** solves all four by compiling declarative pattern rules into a **Non-deterministic Finite Automaton (NFA)** backed by Flink's checkpointed keyed state (e.g., RocksDB).

<div class="architecture-diagram" role="region" aria-label="Apache Flink CEP pipeline showing Kafka source, watermarks, keyBy userId, NFA state machine backed by RocksDB checkpoints, and alert sink" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    K["Kafka Event Stream<br/>(userId, type, amount, eventTime)"] --> WM["Watermark Strategy<br/>Handle out-of-order events"]
    WM --> KEY["keyBy(userId)<br/>Partition state per user"]
    KEY --> NFA["Flink CEP Operator (NFA)<br/>Tracks partial matches<br/>per user in RocksDB"]
    NFA -->|"Complete Match"| ALERT["Alert / Action Sink<br/>(Kafka / PagerDuty)"]
    NFA -. "Timed out partial match<br/>(Side Output)" .-> LATE["Timeout / Audit Sink"]
    NFA -. "Async Snapshot" .-> CHK["Checkpoints<br/>(S3 / Blob Storage)"]

    classDef src fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef op fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef out fill:#dcfce7,stroke:#16a34a,color:#14532d
    class K,WM src
    class KEY,NFA,CHK op
    class ALERT,LATE out
```

</div>

*Diagram 3: How Apache Flink CEP evaluates stateful patterns across millions of users with event-time watermarks and checkpointed NFA state.*

### Example 1: Strict Contiguous `"aabbcc"` in Flink CEP (Java)

Using `.next()` enforces **strict contiguity** (no unrelated events allowed in between), just like KMP—except keyed per user and bounded by a time window:

```java
import org.apache.flink.cep.CEP;
import org.apache.flink.cep.PatternSelectFunction;
import org.apache.flink.cep.PatternStream;
import org.apache.flink.cep.pattern.Pattern;
import org.apache.flink.cep.pattern.conditions.SimpleCondition;
import org.apache.flink.streaming.api.datastream.DataStream;
import java.time.Duration;
import java.util.List;
import java.util.Map;

public record Event(String userId, String type, double amount, long timestamp) {}

// Match exact contiguous sequence: a -> a -> b -> b -> c -> c within 1 minute
Pattern<Event, ?> aabbccPattern = Pattern.<Event>begin("a")
    .where(SimpleCondition.of(e -> "a".equals(e.type())))
    .times(2).consecutive()
    .next("b")
    .where(SimpleCondition.of(e -> "b".equals(e.type())))
    .times(2).consecutive()
    .next("c")
    .where(SimpleCondition.of(e -> "c".equals(e.type())))
    .times(2).consecutive()
    .within(Duration.ofMinutes(1));
```

### Example 2: Real-World Fraud Detection (Gaps Allowed + Time Window)

In System Design interviews, you usually want **relaxed contiguity** (`.followedBy()`), which ignores irrelevant noise events between the events you care about:

```java
// Alert if a user has 3 failed logins followed by a transfer > $10,000 within 5 minutes
Pattern<Event, ?> fraudPattern = Pattern.<Event>begin("failedLogins")
    .where(SimpleCondition.of(e -> "LOGIN_FAIL".equals(e.type())))
    .times(3) // relaxed contiguity by default: ignores page_view noise in between
    .followedBy("largeTransfer")
    .where(SimpleCondition.of(e -> "TRANSFER".equals(e.type()) && e.amount() > 10_000))
    .within(Duration.ofMinutes(5));

DataStream<Event> keyedEvents = rawStream
    .assignTimestampsAndWatermarks(watermarkStrategy)
    .keyBy(Event::userId);

PatternStream<Event> patternStream = CEP.pattern(keyedEvents, fraudPattern);

DataStream<String> alerts = patternStream.select(
    (PatternSelectFunction<Event, String>) match -> {
        List<Event> fails = match.get("failedLogins");
        Event transfer = match.get("largeTransfer").get(0);
        return String.format(
            "FRAUD ALERT: user=%s had %d failed logins before $%.2f transfer",
            transfer.userId(), fails.size(), transfer.amount()
        );
    }
);
```

### Flink CEP Contiguity Modes & Operational Gotchas

| Contiguity Method | Meaning | When to Use |
| :--- | :--- | :--- |
| `.next("b")` | **Strict:** `b` must immediately follow `a` (no noise) | Exact contiguous sequences like `"aabbcc"` |
| `.followedBy("b")` | **Relaxed:** skips unrelated events between `a` and `b` | Fraud detection, user funnels, alerting |
| `.followedByAny("b")` | **Non-deterministic relaxed:** matches all possible pairs | Overlapping/combinatorial sequence analytics |

**Two Production Gotchas to Mention in Interviews:**
1. **Always bound patterns with `.within(Duration)`:** Without a time bound, a partial match (e.g., a user who fails login once and never logs in again) stays in Flink's RocksDB state forever—causing unbounded state growth and slow checkpoints.
2. **Choose the right `AfterMatchSkipStrategy`:** By default (`NO_SKIP`), overlapping events can trigger duplicate alerts. Use `AfterMatchSkipStrategy.skipPastLastEvent()` when you want each matched sequence to consume its events and start fresh.

---

## 4. 10-Second Interview Cheat Sheet

- **Single exact contiguous pattern in a stream (coding):** Mention **KMP** (`O(1)` amortized, zero backtracking) or code **Rabin–Karp Rolling Hash** (`O(1)` per event + ring buffer).
- **Multiple exact patterns in a stream (coding):** Code **Reversed Trie + Ring Buffer** (*LC 1032*); mention **Aho–Corasick** as the `O(1)`-per-event optimization.
- **Noisy events, predicates, per-user keys, or time windows (system design):** Use **Apache Flink CEP** (`keyBy` + Event-Time Watermarks + `.followedBy()` + mandatory `.within(TTL)` + checkpointed RocksDB state).

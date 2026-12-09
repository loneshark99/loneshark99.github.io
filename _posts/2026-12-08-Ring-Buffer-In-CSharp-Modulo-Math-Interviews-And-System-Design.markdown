---
layout: post
title: "Ring Buffers (Circular Buffers) in C#: Modulo Math, Interview Questions, and System Design"
description: "A complete C# guide to Ring Buffers—how modulo and bitmask math wrap array indices cleanly, two C# implementations (Overwrite RingBuffer<T> and LC 622 Circular Queue), classic LeetCode problems (Hit Counter, Moving Average, Stream of Characters), and real-world System Design usage."
date: 2026-12-08 20:21:00 -0800
categories: [csharp, algorithms, system-design]
tags: [csharp, ring-buffer, circular-buffer, data-structures, algorithms, system-design, interview-prep]
---

# Ring Buffers (Circular Buffers) in C#: Modulo Math, Interview Questions, and System Design

A **Ring Buffer** (or **Circular Buffer**) is one of the most useful low-level data structures in software engineering. Physically, it is nothing more than a **fixed-size contiguous array**. Logically, its end wraps back around to index `0` to form a circle.

When you process continuous streams—network packets, audio frames, telemetry metrics, or LeetCode data streams—standard `List<T>` or `LinkedList<T>` structures hurt performance:
- `List.RemoveAt(0)` shifts every remaining element in **`O(n)`**.
- `LinkedList<T>` allocates a new heap object per element, triggering **GC pauses** and **CPU cache misses**.

A Ring Buffer gives you **`O(1)` enqueue, `O(1)` dequeue, `O(1)` overwrite, bounded memory, and zero per-element heap allocations**.

> **Interactive Working Example:** Explore how `_head`, `_tail`, wrap-around indexing, and the LMAX Disruptor work live in the [**Circular Buffer & LMAX Disruptor Interactive Explorer**](https://sites.google.com/view/circularbuffer-ringbuffer/full-page-embed){:target="_blank" rel="noopener noreferrer"}.

---

## 1. The Core Mental Model

A Ring Buffer maintains a fixed array `_buffer` of size `capacity` plus two pointers:
- **`_head` (read pointer):** index of the **oldest** element.
- **`_tail` (write pointer):** index where the **next** element will be written.
- **`_count`:** number of active elements currently stored (`0 .. capacity`).

```text
Capacity = 4

1. Initial (empty):          [ _ | _ | _ | _ ]   head=0, tail=0, count=0
2. Push 'a', 'b', 'c', 'd':  [ a | b | c | d ]   head=0, tail=0, count=4  (FULL!)
                               ^ head & tail wrapped to 0 via 4 % 4

3. Overwrite mode -> Push 'e':
                             [ e | b | c | d ]   head=1, tail=1, count=4
                                   ^ oldest is now 'b'

4. Dequeue() -> returns 'b': [ e | _ | c | d ]   head=2, tail=1, count=3
                                       ^ oldest is now 'c'
```

<div class="architecture-diagram" role="region" aria-label="Circular layout of a 4-slot ring buffer showing modulo wrap-around from index 3 back to index 0" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    S0["Slot 0<br/>'e' (newest)"] -->|"index = (0+1) % 4"| S1["Slot 1<br/>(dequeued)"]
    S1 -->|"index = (1+1) % 4"| S2["Slot 2<br/>'c' (head / oldest)"]
    S2 -->|"index = (2+1) % 4"| S3["Slot 3<br/>'d'"]
    S3 -->|"wrap: (3+1) % 4 = 0"| S0

    classDef active fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef head fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef empty fill:#f3f4f6,stroke:#6b7280,color:#374151
    class S0,S3 active
    class S2 head
    class S1 empty
```

</div>

*Diagram 1: A 4-slot Ring Buffer. Physically it is a flat array `[0..3]`; logically `(i + 1) % 4` connects slot `3` seamlessly back to slot `0`.*

---

## 2. How Modulo Math Powers the Wrap-Around

Every operation in a Ring Buffer relies on four tiny modulo formulas. Memorize these and you will never hit an off-by-one or negative-index bug:

### Formula 1: Moving Forward by 1 (Enqueue / Dequeue)
```csharp
nextIndex = (index + 1) % capacity;
```
- When `capacity = 4`: `0 -> 1 -> 2 -> 3 -> (3 + 1) % 4 = 0`.

### Formula 2: Moving Backward Safely in C# (Finding `Rear` or Walking Recent History)
Suppose `_tail == 0` (it just wrapped) and you want the **most recently written** element (1 slot behind `_tail`).
If you write `(_tail - 1) % capacity` in C#, **`-1 % 4` evaluates to `-1`**, which throws `IndexOutOfRangeException`!

Always **add `capacity` before taking `% capacity`**:
```csharp
// 1 step backward (e.g., Rear element):
int rearIndex = (_tail - 1 + capacity) % capacity;

// k steps backward (e.g., walking recent stream history):
int prevIndex = (_tail - k + capacity) % capacity; // for 1 <= k <= capacity
```
Verify with `_tail = 0, capacity = 4`: `(0 - 1 + 4) % 4 = 3` (the last slot!).

### Formula 3: Logical Size Without a `_count` Variable
If you allocate `capacity + 1` slots (leaving one empty slot to distinguish full from empty), the number of stored elements is:
```csharp
int size = (_tail - _head + capacity) % capacity;
```
*(In interviews, keeping an explicit `_count` integer is cleaner and avoids wasting a slot.)*

### Pro Systems Optimization: Power-of-2 Bitmasking (`&` Instead of `%`)
CPU integer division (`%`) takes ~10–30 clock cycles, whereas bitwise `AND` (`&`) takes **1 cycle**.
When `capacity` is a **power of 2** (e.g., `1024 = 2^10`, so `capacity - 1 = 1023 = 0b1111111111`):
```csharp
// Equivalent to (index + 1) % capacity when capacity is a power of 2!
nextIndex = (index + 1) & (capacity - 1);
```
This is why high-frequency systems like the **LMAX Disruptor** and the **Linux kernel `kfifo`** require ring buffer capacities to be powers of 2.

---

## 3. Clean C# Implementations

Ring Buffers come in **two behavioral flavors**:
1. **Overwrite Mode** (drops oldest when full — used for sliding windows, logs, telemetry, audio).
2. **Bounded FIFO Mode** (rejects or blocks writes when full — used for producer-consumer queues and LeetCode 622).

### 3.1 Generic Overwrite `RingBuffer<T>` (Sliding Windows & Streams)

```csharp
using System;

public class RingBuffer<T>
{
    private readonly T[] _buffer;
    private int _head = 0; // Index of oldest element
    private int _tail = 0; // Index of next write
    private int _count = 0;

    public int Capacity => _buffer.Length;
    public int Count => _count;
    public bool IsEmpty => _count == 0;
    public bool IsFull => _count == _buffer.Length;

    public RingBuffer(int capacity)
    {
        if (capacity <= 0) throw new ArgumentOutOfRangeException(nameof(capacity));
        _buffer = new T[capacity];
    }

    // O(1): Writes item; if full, overwrites oldest and advances _head
    public void Push(T item)
    {
        _buffer[_tail] = item;
        _tail = (_tail + 1) % _buffer.Length;

        if (_count == _buffer.Length)
            _head = (_head + 1) % _buffer.Length; // Oldest was overwritten
        else
            _count++;
    }

    // O(1): Removes and returns the oldest item
    public bool TryDequeue(out T item)
    {
        if (_count == 0)
        {
            item = default!;
            return false;
        }

        item = _buffer[_head];
        _buffer[_head] = default!; // Release reference for GC if T is a reference type
        _head = (_head + 1) % _buffer.Length;
        _count--;
        return true;
    }

    // O(1): Read k-th newest item (0 = most recent, 1 = second most recent, ...)
    public T PeekNewest(int offsetFromNewest = 0)
    {
        if (offsetFromNewest < 0 || offsetFromNewest >= _count)
            throw new ArgumentOutOfRangeException(nameof(offsetFromNewest));

        int idx = (_tail - 1 - offsetFromNewest + _buffer.Length) % _buffer.Length;
        return _buffer[idx];
    }
}
```

### 3.2 Bounded FIFO Queue (*LeetCode 622: Design Circular Queue*)

```csharp
public class MyCircularQueue
{
    private readonly int[] _buffer;
    private int _head = 0;
    private int _tail = 0;
    private int _count = 0;

    public MyCircularQueue(int k) => _buffer = new int[k];

    public bool EnQueue(int value)
    {
        if (IsFull()) return false;
        _buffer[_tail] = value;
        _tail = (_tail + 1) % _buffer.Length;
        _count++;
        return true;
    }

    public bool DeQueue()
    {
        if (IsEmpty()) return false;
        _head = (_head + 1) % _buffer.Length;
        _count--;
        return true;
    }

    public int Front() => IsEmpty() ? -1 : _buffer[_head];

    public int Rear() => IsEmpty()
        ? -1
        : _buffer[(_tail - 1 + _buffer.Length) % _buffer.Length];

    public bool IsEmpty() => _count == 0;
    public bool IsFull() => _count == _buffer.Length;
}
```

---

## 4. Classic Interview Questions Solved with a Ring Buffer

| LeetCode Problem | How the Ring Buffer Solves It | Complexity |
| :--- | :--- | :--- |
| **LC 622** – Design Circular Queue | Direct bounded FIFO ring buffer (`_head`, `_tail`, `_count`). | `O(1)` all ops |
| **LC 641** – Design Circular Deque | Same ring buffer, adding `InsertFront` (`(_head - 1 + k) % k`) and `DeleteLast`. | `O(1)` all ops |
| **LC 346** – Moving Average from Data Stream | `RingBuffer<int>` of size `k` + a `runningSum`. When full, subtract the evicted oldest value before overwriting! | `O(1)` time, `O(k)` space |
| **LC 362** – Design Hit Counter | **300-slot ring buffer** (`times[300]` + `hits[300]`) indexed by `timestamp % 300` for a 5-minute sliding window. | `O(1)` hit, `O(300)=O(1)` query |
| **LC 1032** – Stream of Characters | Bounded ring buffer of size `maxWordLen` paired with a Reversed Trie ([see our Stream Pattern Detection post]({% post_url 2026-12-08-Detecting-Patterns-In-Event-Streams-KMP-Trie-And-Flink-CEP %})). | `O(maxLen)` per char |
| **LC 933** – Number of Recent Calls | Fixed-window timestamp tracking over the last 3000 ms. | `O(1)` amortized |

### Bonus C# Pattern: 5-Minute Hit Counter in `O(1)` Memory (*LC 362*)

Instead of storing every individual timestamp in a queue (which explodes under 100,000 req/sec!), map each second into a **300-bucket Ring Buffer** using `timestamp % 300`:

```csharp
public class HitCounter
{
    private const int WindowSeconds = 300;
    private readonly int[] _times = new int[WindowSeconds];
    private readonly int[] _hits = new int[WindowSeconds];

    // O(1) time, O(1) fixed memory regardless of QPS!
    public void Hit(int timestamp)
    {
        int bucket = timestamp % WindowSeconds;
        if (_times[bucket] != timestamp)
        {
            // Bucket holds stale data from >= 300s ago -> overwrite it
            _times[bucket] = timestamp;
            _hits[bucket] = 1;
        }
        else
        {
            _hits[bucket]++;
        }
    }

    // O(300) = O(1) constant time
    public int GetHits(int timestamp)
    {
        int total = 0;
        for (int i = 0; i < WindowSeconds; i++)
        {
            if (timestamp - _times[i] < WindowSeconds)
                total += _hits[i];
        }
        return total;
    }
}
```

---

## 5. Practical System Design & Production Usage

In System Design interviews, mentioning a Ring Buffer signals strong mechanical sympathy (understanding CPU caches, GC, and backpressure):

1. **Ultra-Low-Latency Event Queues (LMAX Disruptor & Log4j2 Async):**
   Financial exchanges use a pre-allocated, power-of-2 Ring Buffer with lock-free atomic sequence numbers (`Interlocked` / `CAS`) and cache-line padding to pass **millions of messages/sec** between threads with sub-microsecond latency and zero GC pauses. *(Try stepping through the live [Circular Buffer & LMAX Disruptor Interactive Explorer](https://sites.google.com/view/circularbuffer-ringbuffer/full-page-embed){:target="_blank" rel="noopener noreferrer"} to see producer/consumer sequence progression in action.)*
2. **OS Kernels & Network Interface Cards (NIC DMA Rings):**
   Network cards write incoming Ethernet frames directly into a kernel **RX Ring Buffer** via DMA; the OS network stack reads from `_head` while the NIC writes to `_tail`. Linux's `dmesg` kernel log is also a fixed-size ring buffer so boot/error logs never exhaust RAM.
3. **Audio / Video Streaming & Jitter Buffers:**
   A network thread writes arriving media packets into a ring buffer while the audio/video hardware drains frames at a steady rate (e.g., 48 kHz or 60 FPS), absorbing network jitter smoothly.
4. **In-Memory Flight Recorders & Rolling Metrics:**
   Services keep a per-process ring buffer of the **last 1,000 trace/debug events** in RAM. If everything is healthy, old events silently overwrite at zero cost; if a crash or timeout happens, the service dumps the ring buffer for instant post-mortem context.
5. **Bounded Backpressure (`System.Threading.Channels` in .NET):**
   .NET's `Channel.CreateBounded<T>(new BoundedChannelOptions(1024) { FullMode = BoundedChannelFullMode.DropOldest })` implements ring-buffer semantics for async producer–consumer pipelines, letting you choose explicitly between **DropOldest** (telemetry), **DropWrite** (shed load), or **Wait** (backpressure).

---

## Key Takeaways

- **Core math:** Move forward with `(i + 1) % cap`; move backward safely in C# with `(i - k + cap) % cap`; use `& (cap - 1)` when `cap` is a power of 2.
- **Interview signal:** Whenever a problem says *"last `K` elements"*, *"sliding time window with high QPS"*, or *"fixed-capacity queue"*, think **Ring Buffer**.
- **Production signal:** Reach for a Ring Buffer whenever you need **predictable memory**, **zero GC allocation**, and **explicit overflow policy** (overwrite oldest vs. backpressure).

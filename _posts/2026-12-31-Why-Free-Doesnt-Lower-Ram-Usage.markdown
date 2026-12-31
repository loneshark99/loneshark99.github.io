---
layout: post
title: "Why free() Doesn't Lower RAM Usage: Allocators vs. the OS Kernel"
description: "free() returns memory to your process allocator, not to the OS. Allocator caching vs a real leak, jemalloc dirty/muzzy decay, glibc mmap threshold and malloc_trim, and how to prove which one you have."
date: 2026-12-31 13:06:00 -0800
categories: [c, systems]
tags: [c, malloc, jemalloc, glibc, rss, memory, linux, debugging, systems]
---

When debugging C programs (or native-memory-heavy services), it is common to call `free()`, check `top` or `htop`, and see **RSS (Resident Set Size)** stay high. In most cases, this is **not a memory leak**. It is normal behavior caused by the split between your process's **memory allocator** and the **OS kernel**.

> **Working code:** [Blog-Demo-Apps/c/free-rss-allocator](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/free-rss-allocator) — allocates ~51 MB of small blocks, frees 15 of every 16, re-allocates, frees all, and calls `malloc_trim(0)`, printing RSS at each step. Compile-tested and run 2026-12-31 with gcc 13.3.0 (`-std=c2x -Wall -Wextra -pedantic -O2`, no warnings) and clang (`-std=c23`); AddressSanitizer + LeakSanitizer clean. C23 (ISO/IEC 9899:2024) is the current C standard. Allocator facts below verified 2026-12-31 against the jemalloc manual (jemalloc.net) and the glibc manual (sourceware.org).

## 1. The two-layer memory architecture

Memory management happens in two distinct layers. Calling `malloc()` and `free()` talks to the **allocator** inside your process, not directly to the operating system.

![Two-layer memory architecture: your C code calls malloc and free on the in-process allocator (glibc malloc or jemalloc, with free lists and arenas); the allocator requests large chunks from the OS kernel via brk or mmap, and returns pages via munmap or madvise only under its own rules or timers]({{ '/assets/images/c/free-rss-two-layer.svg' | relative_url }})

- **The OS kernel (wholesaler):** manages physical RAM in pages (typically 4 KiB on x86-64; larger on some ARM64 configs). System calls (`brk`, `mmap`) are relatively expensive, so the kernel hands out memory in large chunks.
- **The allocator (middleman):** lives inside your process. It grabs large chunks from the OS, carves out small pieces for `malloc()`, and keeps freed pieces in its own internal pool so future `malloc()` calls are fast.

> **Key takeaway:** `free(ptr)` usually returns memory to the **allocator's free list**, not to the OS. Because the OS still sees those pages mapped to your process, **RSS stays flat**.

## 2. Normal allocator caching vs. a real memory leak

Looking at RSS from outside the process cannot tell you whether memory is *leaked* or *freed-and-cached*. The difference shows up in the **trend over time**:

![RSS trends: healthy allocator caching rises to a high-water mark and plateaus as freed blocks are reused, while a real leak climbs continuously until the OOM killer]({{ '/assets/images/c/free-rss-trends.svg' | relative_url }})

**Healthy caching:** your code allocates, frees, and allocates again. The allocator reuses its internal pool, so RSS hits a high-water mark and **plateaus**. The companion example shows exactly this: after freeing 15/16 of ~51 MB, RSS did not move (56,496 kB before and after), and re-allocating the same pattern did not grow it either.

**Actual leak:** you forget to call `free()`. The allocator can never reuse old blocks, so it keeps requesting new chunks from the OS and RSS **climbs continuously** until OOM.

One nuance the example also shows: freeing *everything* can drop RSS under glibc, because the freed space becomes one contiguous region at the top of the heap that glibc can trim. It is the scattered, pinned case — a few live blocks sprinkled across many pages — where RSS refuses to move.

## 3. How jemalloc returns memory to the OS (the decay cycle)

Unlike glibc malloc (which often holds onto freed small blocks indefinitely), **jemalloc** actively returns unused pages to the OS, just not immediately. It uses a **decay** mechanism to balance speed and RAM usage:

![jemalloc page decay: Active pages become Dirty on free, convert to Muzzy via MADV_FREE after dirty_decay_ms (default 10 seconds), then purge to Clean via MADV_DONTNEED after muzzy_decay_ms (default 0, disabled, in current jemalloc); dirty pages reuse instantly and muzzy pages reuse fast if the kernel has not reclaimed them]({{ '/assets/images/c/free-rss-jemalloc-decay.svg' | relative_url }})

1. **Dirty (`dirty_decay_ms`, default 10 s):** freed pages stay resident and ready for instant reuse. RSS does not drop. Purging is incremental, following a sigmoidal decay curve, not a single cliff at 10 s.
2. **Muzzy:** jemalloc calls `madvise(MADV_FREE)`, telling the kernel *"take these pages if the system needs RAM, otherwise I'll keep them."* The pages still count toward RSS until the kernel actually reclaims them, and reuse is fast if it has not.
3. **Purged / clean:** `madvise(MADV_DONTNEED)` makes the kernel reclaim the physical pages immediately, and **RSS drops**.

Correction to a common claim (including an earlier draft of this post): in current jemalloc, **`muzzy_decay_ms` defaults to 0 — muzzy decay is disabled** — so pages do not sit in the muzzy stage for another 10 s by default. The often-quoted "10 s + 10 s" describes older defaults. Check your build's actual values instead of assuming.

### The fragmentation catch

The OS can only reclaim memory in whole pages. If 1 out of 1,000 small objects on a page is still alive, that single object pins the entire page in RAM and prevents jemalloc from purging it. That is precisely what the example's keep-every-16th pattern demonstrates.

## 4. glibc malloc vs. jemalloc at a glance

| Behavior | glibc malloc (Linux default) | jemalloc |
| :--- | :--- | :--- |
| **Small freed blocks** | Usually kept in process arenas; returned only when a contiguous free region at the heap top passes the trim threshold (default 128 KiB, also dynamically adjusted) | Returned to the OS automatically via decay (`dirty_decay_ms` default 10 s) |
| **Large allocations** | Allocated via `mmap` above the mmap threshold (default 128 KiB, **dynamically raised** up to 32 MiB on 64-bit as large blocks are freed); returned immediately on `free()` while above the threshold | Managed via extents; returned via the decay cycle |
| **RSS under bursty load** | Often stays near peak high-water mark, especially with many arenas (up to 8 × cores on 64-bit) | Drops back down after the decay window |
| **Manual tuning** | `MALLOC_ARENA_MAX`, `malloc_trim(0)`, `MALLOC_MMAP_THRESHOLD_` (setting it pins the threshold and disables dynamic adjustment) | `MALLOC_CONF="dirty_decay_ms:1000,muzzy_decay_ms:0"` |

The dynamic mmap threshold is the trap worth remembering: free a 1 MiB `mmap`'d block and glibc raises the threshold toward 1 MiB, so the *next* 1 MiB allocation may come from the heap arena instead — and then freeing it no longer returns memory to the OS.

## 5. How to prove whether you have a leak

Never rely on `top` / RSS alone to diagnose a leak. Use a tool that intercepts `malloc()` and `free()` inside the process:

- **AddressSanitizer + LeakSanitizer (fast, best during dev):**
  ```bash
  gcc -fsanitize=address,leak -g main.c -o main
  ./main
  ```
- **Valgrind (no recompile needed, slower):**
  ```bash
  valgrind --leak-check=full ./main
  ```

If these tools report **0 bytes lost** while RSS stays high, you are looking at normal allocator caching, not a bug in your code. The companion example is exactly that case: LeakSanitizer exits clean while RSS sits at its plateau.

## 6. RSS vs. working set size (WSS): resident is not the same as in use

RSS answers "how much of this process is in RAM right now?" On Linux, `VmRSS` in `/proc/<pid>/status` is the sum of resident anonymous pages (heap, stack), resident file-backed pages (code, libraries, mapped files), and resident shared-memory pages. Shared pages count in full in every process that maps them, which is why adding RSS across processes can exceed the machine's RAM.

**Working set size (WSS)** answers a different question: "how much memory is this process actually using lately?" In Denning's working-set model, the working set is the set of distinct pages referenced within a recent window, and WSS is the size of that set. It is an estimate of the memory the process needs to run without thrashing. Unlike RSS, WSS is not a standard counter in `top`; it depends on the window you choose, and real systems approximate it rather than track every reference.

The gap between the two is exactly where this post lives:

- After a burst, `free()` shrinks the true working set immediately, but the freed pages stay resident in the allocator's pool, so **RSS sits above WSS** at the high-water mark. Pinned pages widen the gap: one live object keeps a whole page resident even though almost none of it is in the working set.
- jemalloc's decay is, in effect, a mechanism for pulling RSS back down toward WSS after a delay; glibc often leaves the gap in place until trim or exit.
- The gap can also run the other way under memory pressure: pages in the working set may be swapped or evicted, so the process needs more than its current RSS and pays for it in page faults.

So a high RSS with a small, stable working set is usually allocator caching, while a working set that keeps growing is the leak signature from section 2.

**Try it interactively** — the [RSS vs WSS Interactive Memory Visualizer](https://sites.google.com/view/resident-set-size-rss-vs-wss/full-page-embed), embedded below from this site (Google Sites blocks framing, so the same visualizer is hosted here). It models a 512 MB container: try the three scenarios — the "fake leak" where `free()` without purge keeps RSS and WSS high, heavy file I/O where total memory hits 100% but WSS stays safe, and the case where RSS looks fine right before a Kubernetes OOMKill. Hover or tap the RSS, WSS, and Total cards to see exactly which memory blocks each metric counts.

<iframe src="{{ '/assets/visualizers/rss-vs-wss.html' | relative_url }}" title="RSS vs WSS Interactive Memory Visualizer" loading="lazy" style="width:100%;height:1400px;border:1px solid #d0d7de;border-radius:12px;margin:16px 0"></iframe>

If the embed does not load, open the [visualizer full-page]({{ '/assets/visualizers/rss-vs-wss.html' | relative_url }}) or the [original on Google Sites](https://sites.google.com/view/resident-set-size-rss-vs-wss/full-page-embed).

The lesson in one line: after `free()`, the memory moves to the allocator cache and both RSS and WSS stay high until a purge returns pages to the OS — while active file cache counts toward WSS but never shows in RSS, which is why RSS alone can look safe right before an OOMKill.


## Practice

Run the [example](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/free-rss-allocator), then: (1) change the keep pattern to every 2nd block, then to none, predicting RSS before each run; (2) raise the block size above 128 KiB and watch RSS drop on free; (3) explain, in one sentence each, why the plateau is not a leak and why `malloc_trim(0)` worked at the end.

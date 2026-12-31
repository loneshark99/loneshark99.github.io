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

**Try it interactively** — an in-page version of the [RSS vs WSS Interactive Memory Visualizer](https://sites.google.com/view/resident-set-size-rss-vs-wss/full-page-embed). Each cell is a 1 MB chunk of pages. Run a burst, free most of it, then watch what RSS and WSS do under each allocator.

<div id="rsswss-viz" style="border:1px solid #d0d7de;border-radius:12px;padding:16px;margin:16px 0;font-family:inherit">
<style>
#rsswss-viz .rw-row{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin:8px 0}
#rsswss-viz label{font-size:14px}
#rsswss-viz button{padding:7px 12px;border-radius:8px;border:1px solid #888;background:#f6f8fa;cursor:pointer;font-size:14px}
#rsswss-viz button:hover{background:#eaeef2}
#rsswss-viz .rw-grid{display:grid;grid-template-columns:repeat(20,1fr);gap:3px;margin:12px 0}
#rsswss-viz .rw-cell{aspect-ratio:1;border-radius:3px;background:#e5e7eb;border:1px solid #d1d5db}
#rsswss-viz .rw-active{background:#2563eb}
#rsswss-viz .rw-cached{background:#f59e0b}
#rsswss-viz .rw-muzzy{background:#fcd34d}
#rsswss-viz .rw-pinned{background:#dc2626}
#rsswss-viz .rw-evicted{background:#7c3aed}
#rsswss-viz .rw-metrics{display:flex;flex-wrap:wrap;gap:16px;font-size:15px;margin:8px 0}
#rsswss-viz .rw-legend{font-size:13px;color:#555}
#rsswss-viz .rw-swatch{display:inline-block;width:12px;height:12px;border-radius:3px;vertical-align:-1px;margin:0 4px 0 10px}
</style>
<div class="rw-row">
<label>Burst size <input id="rw-burst" type="range" min="20" max="120" value="96" step="4"> <b id="rw-burst-v">96 MB</b></label>
<label>Freed after burst <input id="rw-free" type="range" min="0" max="100" value="90" step="5"> <b id="rw-free-v">90%</b></label>
<label>Allocator
<select id="rw-alloc"><option value="glibc">glibc malloc</option><option value="jemalloc">jemalloc</option></select></label>
<label><input id="rw-pin" type="checkbox" checked> One live object pins every 16th freed chunk</label>
</div>
<div class="rw-row">
<button id="rw-run" type="button">1. Burst, then free()</button>
<button id="rw-wait" type="button">2. Wait 10 s (decay)</button>
<button id="rw-trim" type="button">malloc_trim(0)</button>
<button id="rw-pressure" type="button">Memory pressure</button>
<button id="rw-reset" type="button">Reset</button>
</div>
<div class="rw-grid" id="rw-grid"></div>
<div class="rw-metrics">
<span>RSS: <b id="rw-rss">0 MB</b></span>
<span>WSS: <b id="rw-wss">0 MB</b></span>
<span>Gap (RSS − WSS): <b id="rw-gap">0 MB</b></span>
<span id="rw-note"></span>
</div>
<div class="rw-legend">
<span class="rw-swatch" style="background:#2563eb"></span>in working set + resident
<span class="rw-swatch" style="background:#f59e0b"></span>freed, cached by allocator (resident only)
<span class="rw-swatch" style="background:#fcd34d"></span>muzzy (MADV_FREE)
<span class="rw-swatch" style="background:#dc2626"></span>pinned by one live object
<span class="rw-swatch" style="background:#7c3aed"></span>in working set, evicted (page faults)
<span class="rw-swatch" style="background:#e5e7eb"></span>not resident
</div>
<script>
(function () {
  var TOTAL = 120, cells = [], state = [];
  var grid = document.getElementById('rw-grid');
  for (var i = 0; i < TOTAL; i++) {
    var d = document.createElement('div');
    d.className = 'rw-cell';
    grid.appendChild(d);
    cells.push(d); state.push('none');
  }
  function el(id) { return document.getElementById(id); }
  function render(note) {
    var rss = 0, wss = 0;
    for (var i = 0; i < TOTAL; i++) {
      var s = state[i];
      cells[i].className = 'rw-cell' + (s === 'none' ? '' : ' rw-' + s);
      if (s === 'active' || s === 'cached' || s === 'muzzy' || s === 'pinned') rss++;
      if (s === 'active' || s === 'pinned' || s === 'evicted') wss++;
    }
    el('rw-rss').textContent = rss + ' MB';
    el('rw-wss').textContent = wss + ' MB';
    el('rw-gap').textContent = (rss - wss) + ' MB';
    if (note) el('rw-note').textContent = note;
  }
  function syncLabels() {
    el('rw-burst-v').textContent = el('rw-burst').value + ' MB';
    el('rw-free-v').textContent = el('rw-free').value + '%';
  }
  el('rw-burst').addEventListener('input', syncLabels);
  el('rw-free').addEventListener('input', syncLabels);
  el('rw-run').addEventListener('click', function () {
    var burst = parseInt(el('rw-burst').value, 10);
    var freePct = parseInt(el('rw-free').value, 10) / 100;
    var pin = el('rw-pin').checked;
    var freedTarget = Math.round(burst * freePct), freedSeen = 0;
    for (var i = 0; i < TOTAL; i++) {
      if (i >= burst) { state[i] = 'none'; continue; }
      // Free evenly spread chunks so pinning is visible across the heap.
      var shouldFree = Math.floor((i + 1) * freePct) > Math.floor(i * freePct);
      if (shouldFree && freedSeen < freedTarget) {
        freedSeen++;
        state[i] = (pin && freedSeen % 16 === 0) ? 'pinned' : 'cached';
      } else {
        state[i] = 'active';
      }
    }
    render('free() shrank the working set instantly; RSS stayed at the high-water mark.');
  });
  el('rw-wait').addEventListener('click', function () {
    if (el('rw-alloc').value === 'glibc') {
      render('glibc: no decay timer. Cached chunks stay resident until trim or reuse.');
      return;
    }
    var moved = 0;
    for (var i = 0; i < TOTAL; i++) {
      if (state[i] === 'cached') { state[i] = 'muzzy'; moved++; }
      else if (state[i] === 'muzzy') { state[i] = 'none'; moved++; }
    }
    render(moved ? 'jemalloc decay: dirty → muzzy (MADV_FREE) → purged. Pinned chunks cannot purge.' : 'Nothing left to decay. Pinned chunks stay resident.');
  });
  el('rw-trim').addEventListener('click', function () {
    var trimmed = 0, blocked = false;
    for (var i = TOTAL - 1; i >= 0; i--) {
      if (state[i] === 'cached' || state[i] === 'muzzy') {
        if (!blocked) { state[i] = 'none'; trimmed++; }
      } else if (state[i] !== 'none') {
        blocked = true; // live/pinned chunk blocks heap-top trim below it
      }
    }
    render(trimmed ? 'malloc_trim returned the contiguous free region at the heap top (' + trimmed + ' MB). Scattered cached chunks below live data stay.' : 'Nothing trimmable at the heap top.');
  });
  el('rw-pressure').addEventListener('click', function () {
    var evicted = 0;
    for (var i = 0; i < TOTAL; i++) {
      if ((state[i] === 'muzzy' || state[i] === 'cached')) state[i] = 'none';
      else if (state[i] === 'active' && i % 3 === 0) { state[i] = 'evicted'; evicted++; }
    }
    render('Pressure reclaims cached/muzzy first, then evicts working-set pages: now WSS > RSS and the process pays in page faults.');
  });
  el('rw-reset').addEventListener('click', function () {
    for (var i = 0; i < TOTAL; i++) state[i] = 'none';
    render('Reset. Run a burst to start.');
  });
  syncLabels();
  render('Run a burst to start.');
})();
</script>
</div>

The lesson in one line: after `free()`, WSS drops immediately and RSS does not. Switch the allocator to jemalloc and press "Wait 10 s" twice to watch decay pull RSS back toward WSS — except the red pinned chunks, which no timer can purge. Original visualizer: [RSS vs WSS Interactive Memory Visualizer](https://sites.google.com/view/resident-set-size-rss-vs-wss/full-page-embed).


## Practice

Run the [example](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/free-rss-allocator), then: (1) change the keep pattern to every 2nd block, then to none, predicting RSS before each run; (2) raise the block size above 128 KiB and watch RSS drop on free; (3) explain, in one sentence each, why the plateau is not a leak and why `malloc_trim(0)` worked at the end.

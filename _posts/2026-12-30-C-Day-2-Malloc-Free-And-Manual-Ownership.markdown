---
layout: post
title: "C, Day 2: malloc/free and Manual Ownership"
description: "Day 2 of a 10-day C refresher series: malloc, calloc, realloc, free, dangling pointers, use-after-free, double-free and leaks — manual ownership discipline with sanitizers catching each bug, plus practice."
date: 2026-12-30 07:30:00 -0800
categories: [c, systems]
tags: [c, malloc, memory, ownership, linux, systems, interview]
series: c
series_day: 2
---

# C, Day 2: malloc/free and Manual Ownership

{% include series-nav.html %}

Day 1 was the memory model: a pointer is an address plus a type, and nobody polices it. Today is the bill for that freedom. Heap memory in C has exactly one rule — **somebody owns each block, and that owner frees it exactly once** — and the language enforces none of it. No GC, no reference counting, no `using` block. The discipline Java and C# automate is a convention you keep by hand, and every classic C security bug is that convention breaking.

> **Working code:** [Blog-Demo-Apps/c/day-02-malloc-free-ownership](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/day-02-malloc-free-ownership) — `main.c` (the clean discipline), `buggy.c` (use-after-free, double-free, and a leak, on purpose), and a README with build commands, expected output, and practice. Verified 2026-12-30: **C23 (ISO/IEC 9899:2024)** is the current standard, `-std=c23`. Compile-tested and run 2026-12-21, re-verified 2026-12-30 with clang 23.1.8 (`-std=c23 -Wall -Wextra -pedantic`, clean run) and gcc 13.3.0 (`-std=c2x`, GCC 13 spelling of the same mode) plus AddressSanitizer/UBSan (`main.c` clean; `buggy.c` caught at heap-use-after-free).

Today's question:

> **In C# the GC frees, in Java the GC frees. In C I call `free(p)`. What exactly did I just promise, and what breaks when I break it?**

## The model answer

> `malloc(n)` hands you `n` uninitialized bytes and one obligation: that exact pointer gets passed to `free` exactly once, by exactly one owner, after the last use. `free` does not clear your pointer — after it, the variable still holds the old address, now dangling: address kept, object gone. Reading through it is use-after-free, freeing it again is double-free, never freeing it is a leak, and all three are undefined behavior, which in practice means "may crash, may print garbage, or may appear to work while corrupting the heap." That last one is why these bugs ship. C# `IDisposable` and Java try-with-resources automate the *timing* of release; C leaves timing, identity, and exactly-once entirely to you — which is precisely the discipline Rust's ownership system later turned into a compile-time check.

## The four functions, traced

```c
int *scores = calloc(4, sizeof *scores);   // zero-initialized (malloc would be garbage)
if (scores == NULL) { perror("calloc"); return 1; }   // allocation can fail: check
for (int i = 0; i < 4; i++) scores[i] = (i + 1) * 10;

int *grown = realloc(scores, 8 * sizeof *grown);       // may MOVE the block
if (grown == NULL) { perror("realloc"); free(scores); return 1; }
scores = grown;    // old address dangles now; never touch it again

free(scores);
scores = NULL;     // free() does not clear your pointer; you do
free(scores);      // free(NULL) is a defined no-op, safe
```

Three details carry the whole day:

- **`calloc` vs `malloc`:** `malloc` bytes are uninitialized — whatever the last tenant left. `calloc(count, size)` zeroes them and checks the multiplication for overflow. Reading uninitialized heap is its own bug class.
- **`realloc` through a temp pointer:** `scores = realloc(scores, bigger)` looks fine and leaks on failure — if `realloc` returns `NULL`, the old block is still allocated but you just overwrote the only pointer to it. The temp-pointer version keeps the old block reachable so you can free it or keep using it.
- **Ownership transfer is a comment, not a type:** when a function returns a `malloc`'d pointer (`make_greeting` in `main.c`), the caller now owns it and must free it once. Nothing in the signature says so. In C# the return type plus GC say it for you; in C the README/comment *is* the contract. That is why real C APIs (RocksDB's C API included) document "caller frees" on every function that returns a pointer.

## The three bugs, caught red-handed

`buggy.c` commits each sin on purpose. Build it with AddressSanitizer and each one is caught deterministically instead of corrupting silently:

```sh
gcc -std=c2x -Wall -Wextra -pedantic -g -fsanitize=address,undefined buggy.c -o buggy
./buggy uaf     # ERROR: AddressSanitizer: heap-use-after-free
./buggy double  # ERROR: AddressSanitizer: attempting double-free
./buggy leak    # ERROR: LeakSanitizer: detected memory leaks (256 bytes)
```

Without ASan, all three are undefined behavior. The use-after-free read may even print the old value `42` and look correct — the freed block often still holds its bytes until the allocator reuses it. That is the systems lesson underneath Flink/RocksDB native-memory debugging too: off-heap bugs don't fail at the bug site, they fail later, somewhere unrelated, when the reused block's new owner notices. ASan/valgrind exist to move the failure back to the exact line.

## Why this matters for the systems I already run

- **RocksDB / Flink off-heap:** block cache and memtable memory is `malloc`'d with manual lifetimes. A leak there shows up as VmRSS creeping while the JVM heap graph looks innocent; a use-after-free shows up as a segfault in native code far from the cause. Today's vocabulary — owner, dangling, exactly-once — is how those postmortems are written.
- **The allocator is not the kernel:** `free` usually returns memory to the process's allocator (glibc malloc, jemalloc), not to the OS. RSS staying high after freeing is normal allocator behavior, not automatically a leak — LeakSanitizer/valgrind tell you which one you actually have.
- **Rust, again:** Day 1 said ownership exists because manual discipline fails at scale. Today you felt the three failure modes it eliminates at compile time: no use-after-free (borrow checker), no double-free (single owner), no leak-by-forgetting (drop at scope end).

## Practice (~30 min)

From the example README: run `main.c`, rebuild with ASan and confirm zero reports; run all three `buggy` modes and for each say out loud which line broke ownership and what the pointer held afterward; write `int *dup_ints(const int *src, size_t n)` returning a heap copy the caller frees, test it ASan-clean; then remove one `free` from your test and read the LeakSanitizer report until you can predict it before running.

References: Beej's Guide to C Programming (memory allocation chapter), K&R *The C Programming Language* ch. 5–6, `man 3 malloc`.

Tomorrow, Day 3: structs, arrays, and strings as `char *` — layout, padding, and why a C string is just a pointer plus a promise about a `'\0'`.

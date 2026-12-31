---
layout: post
title: "C, Day 1: Pointers and the Memory Model"
description: "Day 1 of a 10-day C refresher series: pointers, stack vs heap vs static storage, array decay, and what C exposes that C#/Java hide — with a compile-tested example and practice."
date: 2026-12-19 13:45:00 -0800
categories: [c, systems]
tags: [c, pointers, memory, linux, systems, interview]
series: c
series_day: 1
---

# C, Day 1: Pointers and the Memory Model

{% include series-nav.html %}

This is Day 1 of a 10-day C series. I did C as a kid, so this is a refresher with a purpose: C is portable assembly. There is no hidden runtime, no garbage collector guessing when to pause. You talk directly to bytes, memory addresses, and the OS kernel — and once that clicks, what the JVM/CLR do underneath, and why RocksDB native memory behaves the way it does, stops being magic.

> **Working code:** [Blog-Demo-Apps/c/day-01-pointers-memory-model](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/day-01-pointers-memory-model) — `main.c` plus README with build commands, expected output, and practice. Verified 2026-12-19: **C23 (ISO/IEC 9899:2024)** is the current standard, `-std=c23`. Compile-tested with clang 23.1.8 (`-std=c23 -Wall -Wextra -pedantic`) and gcc 13.3.0 (`-std=c2x`, GCC 13's spelling of the same mode).

Today's question:

> **In C# I have references and `ref`. In Java, object references. What does a C pointer give me that they hide — and what does it cost?**

## The model answer

> A pointer is a variable whose value is a memory address, plus a type that says how to interpret the bytes there and how far `+1` moves. `&x` takes an address, `*px` dereferences it. That is the whole mechanism — no bounds check, no lifetime tracking, no null check unless you write one. C# `ref` is a managed, always-valid alias the runtime polices; a Java reference is an opaque handle the GC can relocate. A C pointer is the raw address itself: you can do arithmetic on it, store it, cast it, and be wrong with it. Every power and every classic C bug — dangling pointer, use-after-free, buffer overflow — is that one decision viewed from two sides.

## Three places memory lives

Fix one program and trace where each object sits:

```c
static int global_counter = 42;   // static storage: whole program lifetime

int main(void) {
    int x = 10;                   // automatic storage (stack): dies at }
    int *px = &x;                 // px is also a stack variable, holding &x
    int *heap = malloc(sizeof *heap);  // heap: lives until you free() it
    *heap = 99;
    free(heap);
    heap = NULL;                  // after free, heap dangles; NULL makes it visible
}
```

- **Stack (automatic):** fast, scoped, fixed-size-ish. Returning `&x` from a function is the classic dangling-pointer bug — the frame is gone.
- **Heap (`malloc`/`free`):** you own the lifetime completely. Day 2 is about what that ownership discipline looks like manually — and it is exactly the discipline Rust's ownership (Day 3 of the parallel Rust series) later automates.
- **Static:** globals and `static` locals, zero-initialized, live until exit.

## Arrays decay, and the length is gone

```c
int arr[4] = {10, 20, 30, 40};
int *p = arr;              // p == &arr[0]
*(p + 2) == arr[2] == p[2] == 2[arr]   // all the same address arithmetic
sizeof arr == 16           // whole array, known here
sizeof p   == 8            // just an address (64-bit); length lost
```

`p + 1` moves 4 bytes because `p` is `int *` — pointer arithmetic is scaled by the pointee type. This is why C functions take `(int *buf, size_t len)` pairs everywhere, and why forgetting the length is a buffer-overflow factory. A C# `int[]` carries its length and bounds-checks; C carries neither. When you read Linux syscall headers or RocksDB's C API, that `(pointer, length)` pair is the contract.

## Why this matters for the systems I already run

- **RocksDB / Flink state:** off-heap memory, block cache, memtables — those are `malloc`'d regions with manual lifetimes. VmRSS vs heap graphs make sense once you see there is no GC to collect them.
- **Linux:** the entire syscall interface (`fork`, `exec`, `pipe`, `mmap`, `epoll`) is defined in C headers with pointers and lengths. Days 5-10 walk that interface directly.
- **Rust:** ownership exists because manual `free` discipline fails at scale. Feeling it in C first makes the borrow checker read as a solution, not a restriction.

## Practice (~30 min)

From the example README: verify `p[2]`, `*(arr + 2)`, `2[arr]`; write `swap(int *, int *)`; remove the `free` and read the valgrind/ASan leak report; then explain out loud what C exposes that `ref`/references hide.

References: Beej's Guide to C Programming (free), K&R *The C Programming Language*.

Tomorrow, Day 2: `malloc`/`free` and manual ownership — dangling pointers and use-after-free, on purpose, with sanitizers watching.

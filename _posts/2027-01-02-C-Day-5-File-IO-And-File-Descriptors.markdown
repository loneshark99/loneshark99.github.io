---
layout: post
title: "C, Day 5: File I/O and File Descriptors"
description: "Day 5 of a 10-day C refresher series: file descriptors as indexes into the kernel's open-file table, open/read/write/lseek/close, partial reads and writes, EINTR, FILE* buffering vs raw fds, and why write returning is not durability, plus practice."
date: 2027-01-02 07:30:00 -0800
categories: [c, systems]
tags: [c, file-io, file-descriptors, linux, syscalls, systems, interview]
series: c
series_day: 5
---

# C, Day 5: File I/O and File Descriptors

{% include series-nav.html %}

Days 1-4 were about memory you own: pointers, heap blocks, structs, linked nodes. Today the pointer discipline meets the kernel. In Java you open a `FileInputStream`, in C# a `FileStream`, and both quietly wrap the same thing underneath: a file descriptor. In C there is no stream object. There is a small `int`, and a table in the kernel that the `int` indexes. Everything else — sockets on Day 9, `epoll` on Day 10, pipes on Day 7 — is built on that one idea, because on Linux almost everything you can read or write is presented as a file with a descriptor.

> **Working code:** [Blog-Demo-Apps/c/day-05-file-io-file-descriptors](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/day-05-file-io-file-descriptors) — `main.c` (`open`/`write_all`/`fstat`/`lseek`/`read`/`close`, partial-transfer loops, `EINTR` retry) and a README with build commands, expected output, and practice. Verified 2027-01-02: **C23 (ISO/IEC 9899:2024)** is the current standard, `-std=c23`. These file APIs are POSIX, not ISO C, so the source defines `_POSIX_C_SOURCE 200809L` before any header. Compile-tested and run 2027-01-02 with clang 23.1.8 (`-std=c23 -Wall -Wextra -pedantic`, no warnings) and gcc 13.3.0 (`-std=c2x`, GCC 13 spelling of the same mode) plus AddressSanitizer/UBSan, clean.

Today's question:

> **In C# `File.ReadAllText` just returns a string. What is actually happening underneath, and why does C make me loop on `read` and `write`?**

## The model answer

> A file descriptor is a small non-negative `int` indexing this process's table of open files: 0 is stdin, 1 stdout, 2 stderr, and `open` returns the lowest free slot, normally 3 for your first file. Behind the index, the kernel keeps an open-file description: which file, which flags, and the current offset. `read` and `write` copy raw bytes between your buffer and the kernel and advance that shared offset, but either may transfer fewer bytes than you asked for, so correct code loops on the returned count. `read` returns `>0` for bytes read, `0` for EOF, and `-1` for error, with `errno` saying why and `EINTR` meaning retry. `FILE*` from `fopen` is a buffered layer on top of an fd. And `write` returning means bytes reached the kernel's page cache, not the disk: durability is `fsync`, which is exactly the cost a write-ahead log pays on every commit.

## The descriptor table

```c
#define _POSIX_C_SOURCE 200809L   // before any header, or strict
                                  // -std=c23 hides the POSIX APIs
#include <fcntl.h>
#include <unistd.h>

int fd = open("day05-demo.txt", O_RDWR | O_CREAT | O_TRUNC, 0644);
```

Three layers, and keeping them separate is the whole mental model:

1. **The fd** — an `int` in your process, an index and nothing more. It is not a pointer; you cannot dereference it, and its value means nothing outside your process.
2. **The open-file description** — kernel state created by `open`: the file it refers to, the access flags, and the current offset. This is where the offset lives, which matters below.
3. **The file itself** — the inode and its bytes on disk, shared by everyone who opens it.

`O_CREAT` creates the file if missing, using the mode `0644` masked by your `umask` (so `0644` requested can become `0640` or `0600` on disk). `O_TRUNC` cuts an existing file to length 0; leave it off and a shorter rewrite leaves the old tail bytes sitting after your new content, a classic bug. `O_RDWR` gives one descriptor for both directions. If `open` fails it returns `-1` and sets `errno`; `perror("open")` prints the human version. There are no exceptions to catch, so the check is not optional decoration, it is the error handling.

Why the lowest free slot? Because the table is an array and the kernel fills the first hole. The example prints `fd=3` because 0, 1, 2 are taken before `main` even runs. That rule sounds like trivia until Day 7, where `dup2` deliberately exploits it to redirect stdout into a pipe or file, which is all shell redirection ever was.

## Partial transfers: the loop is the API

```c
static int write_all(int fd, const char *buf, size_t len)
{
    while (len > 0) {
        ssize_t n = write(fd, buf, len);
        if (n < 0) {
            if (errno == EINTR) continue;  // interrupted, retry
            return -1;
        }
        buf += (size_t)n;
        len -= (size_t)n;
    }
    return 0;
}
```

`write(fd, buf, 36)` is a request, not a promise. To a regular file it usually moves everything, but to a pipe or socket it may accept only part of the buffer, and a signal can interrupt it after some bytes already moved. The return value is how many bytes actually went; ignoring it is how data silently truncates under load, which is to say in production and never in your test. `EINTR` is the special error meaning a signal arrived before progress: not a failure, just retry. Note `ssize_t`, the signed type: it has to hold every valid byte count plus `-1`, which is why `read`/`write` do not return `size_t`.

`read` is the mirror. The example asks for 8 bytes at a time and gets chunks of 8, 8, 8, 8, then 4, then a final call returning `0`. That `0` is EOF, a normal result, not an error. And `read` does not NUL-terminate your buffer — Day 3's rule again: bytes are not strings until you make them strings. The count is the truth; `buf[n] = '\0'` in the example exists only so `printf` can show the chunk.

## The offset is kernel state

After writing 36 bytes, the offset sits at 36, the end of the file. Read now and you get `0` immediately, which looks like an empty file and is actually a positioning fact. The example rewinds explicitly:

```c
lseek(fd, 0, SEEK_SET);   // offset back to the start
```

Because the offset lives in the open-file description, not in your process memory, anything sharing that description shares the position. Two separate `open` calls on the same path get independent offsets; a `fork`ed child (Day 6) inherits the descriptor and shares the offset with the parent, so parent and child writes interleave at one moving position. `O_APPEND` is the flag version of this discipline: every write first seeks to the current end, atomically, which is what makes multi-process log appending safe-ish. When you have seen Kafka or Flink checkpoint files, or RocksDB's WAL, this shared-offset question — who owns the position, and what happens when two writers share it — is underneath every design decision.

## `FILE*` is buffering on top of an fd

`fopen`/`fprintf`/`fgets` are ISO C; `open`/`write` are POSIX. A `FILE*` wraps an fd (get it back with `fileno`) and adds a user-space buffer, so a thousand small `fprintf` calls become a handful of `write` syscalls. The buffer policy explains a rite-of-passage bug: `printf` to a terminal is line-buffered, so output appears per newline, but `printf` to a pipe or file is block-buffered, so the same program redirected to a log seems to print nothing, then everything at exit — or nothing at all if it crashes with the buffer unflushed. Mixing layers makes it worse: `printf("a")` sits in the `FILE*` buffer while `write(1, "b", 1)` goes straight to the kernel, and the output order is `ba`. Pick one layer per stream, or flush at the boundary. This is also why your Java `BufferedInputStream` exists: the syscall is the expensive part, and batching is the fix, in every language.

## `write` returning is not durable

The deepest gotcha: a successful `write` means the bytes are in the kernel's page cache. The machine can lose power a millisecond later and those bytes are gone, with your program having long since reported success. `fsync(fd)` is the call that forces data (and, with care, metadata) to stable storage, and it is slow because it waits for actual hardware. Every storage engine you have used is negotiating this exact trade: RocksDB's WAL `fsync`s (or syncs with options) before acknowledging a write, Flink checkpoints flush state to durable storage before marking a checkpoint complete, and databases that skip the sync are faster right up until the crash that exposes them. When an interviewer asks what `flush` means in Java or C#, the honest answer is: which flush — the user-space buffer to the kernel, or the kernel to the disk? They are different operations with different guarantees, and C is where you can see both.

## Closing, and fd reuse

`close(fd)` frees the slot, and the next `open` reuses the lowest free number — your old fd. So use-after-close is Day 2's use-after-free with a nastier twist: the stale number may now name a completely different file, and your stray `write` corrupts that file silently instead of crashing. Close exactly once, check the return on files you wrote (delayed write errors can surface at `close`), and treat an fd you have closed as a dangling pointer: set it to `-1` if it stays in scope.

## Gotchas

- Forgetting `_POSIX_C_SOURCE` (or compiling with strict `-std=c23` and no feature macro): `open`/`read`/`write` appear undeclared, because they are POSIX, not ISO C. The macro must come before the first header.
- Assuming `read` fills the buffer or NUL-terminates it. It does neither; loop on the count, terminate it yourself.
- Reading right after writing without `lseek`. You are at EOF; `0` is positioning, not emptiness.
- Omitting `O_TRUNC` on a rewrite and leaving a stale tail, or passing a mode without `O_CREAT` and wondering why permissions never change.
- Mixing `printf` and `write(1, ...)` and getting reordered output from the two layers.
- Treating `write` success as durability. Page cache is not disk; `fsync` is the durability boundary, and it costs what it costs.

## Interview Q&A

**Q: What is a file descriptor, exactly?**
A small non-negative integer indexing the process's open-file table. 0, 1, 2 are stdin/stdout/stderr; `open` returns the lowest free slot. Behind it the kernel holds an open-file description with the file, flags, and shared offset. Sockets, pipes, and devices all use the same mechanism, which is why `select`/`poll`/`epoll` can wait on all of them uniformly.

**Q: Why must `read`/`write` code loop?**
Either call may transfer fewer bytes than requested — pipes, sockets, signals — and the return value says how many actually moved. `read` returning 0 is EOF, -1 is error, `EINTR` means retry. Ignoring partial transfers truncates data under exactly the load conditions tests miss.

**Q: `FILE*` vs fd, and what does flush guarantee?**
`FILE*` is a buffered ISO C layer over a POSIX fd; buffering batches syscalls but reorders against raw `write` and changes behaviour between terminal and pipe. Flushing a `FILE*` pushes bytes to the kernel; only `fsync` on the fd pushes them toward durable storage. A WAL acknowledges after the second, not the first.

## Practice (~30 min)

From the example README: delete the `lseek` in a scratch copy and predict the output before running; write a `cat` clone with a 4 KiB buffer and `write_all`, verified byte-identical with `cmp` on a binary file; reproduce the stale-tail bug by rewriting without `O_TRUNC`; close fd 3, open a different file, and explain why use-after-close corrupts the wrong file; then explain fd vs `FILE*`, partial transfers, and where `fsync` fits in a WAL, out loud.

References: Beej's Guide to C Programming (file I/O), K&R *The C Programming Language* ch. 8 (the UNIX system interface — still the clearest 30 pages on this), `man 2 open`, `man 2 read`, `man 2 write`, `man 2 lseek`.

Tomorrow, Day 6: `fork`/`exec`/`waitpid` and a tiny shell — where the descriptor table you met today gets inherited by a child process.

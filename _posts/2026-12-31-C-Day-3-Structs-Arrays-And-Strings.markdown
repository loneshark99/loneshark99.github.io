---
layout: post
title: "C, Day 3: Structs, Arrays, and Strings as char*"
description: "Day 3 of a 10-day C refresher series: struct layout and padding traced with offsetof, array decay and the pointer-plus-length convention, and strings as char arrays with a NUL-terminator promise, plus practice."
date: 2026-12-31 07:30:00 -0800
categories: [c, systems]
tags: [c, structs, arrays, strings, memory, linux, systems, interview]
series: c
series_day: 3
---

# C, Day 3: Structs, Arrays, and Strings as char*

{% include series-nav.html %}

Day 1: a pointer is an address plus a type. Day 2: heap blocks have exactly one owner who frees exactly once. Today is what the bytes at an address actually look like. In C# and Java, a class hides its layout, an array knows its length, and a string is an object. In C, a struct is a layout you can measure, an array is contiguous elements with no length stored anywhere, and a string is a `char` array plus a promise about a `'\0'`. That is not primitive for its own sake: it is why C data structures are fast, why serialization bugs exist, and why half the classic buffer overflows happen.

> **Working code:** [Blog-Demo-Apps/c/day-03-structs-arrays-strings](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/day-03-structs-arrays-strings) — `main.c` (layout/padding traced with `offsetof`, struct copy vs pointer, array decay, mutable `char[]` vs string literal, bounded copy with truncation detection) and a README with build commands, expected output, and practice. Verified 2026-12-31: **C23 (ISO/IEC 9899:2024)** is the current standard, `-std=c23`. Compile-tested and run 2026-12-31 with clang 23.1.8 (`-std=c23 -Wall -Wextra -pedantic`, no warnings) and gcc 13.3.0 (`-std=c2x`, GCC 13 spelling of the same mode) plus AddressSanitizer/UBSan, clean.

Today's question:

> **In Java, `arr.length` and `s.length()` just work, and I never think about field order in a class. What is C actually storing, and what do I have to carry myself?**

## The model answer

> A struct stores its members in declaration order, each aligned to its own alignment, with padding bytes inserted between them — so field order changes `sizeof`, and the padding is part of the object. An array stores only its elements, back to back, with no length; in most expressions it decays to a pointer to element zero, which is why C APIs pass `(pointer, length)` pairs and why `sizeof` on a parameter gives pointer size. A string stores characters plus a terminating `'\0'`; there is no length field, so `strlen` walks until it finds the terminator, and if the terminator is missing it walks into whatever memory follows. C# structs copy like C structs, but C# strings and Java arrays carry length and bounds checks that C leaves to you: in C, length, termination, and layout are conventions you maintain, not facts the runtime enforces.

## Struct layout, traced byte by byte

```c
struct BadLayout  { char tag; double value; int count; };  // sizeof = 24
struct GoodLayout { double value; int count; char tag; };  // sizeof = 16
```

Same three fields, 8 bytes apart. The trace from `main.c` (x86-64 Linux):

```text
sizeof BadLayout=24 (tag@0 value@8 count@16)
sizeof GoodLayout=16 (value@0 count@8 tag@12)
```

Why: a `double` wants 8-byte alignment, so after `tag` at offset 0 the compiler inserts 7 padding bytes to place `value` at offset 8. `count` lands at 16, then 4 tail-padding bytes round the struct up to a multiple of its strictest alignment (8), so that in an array of these structs every element's `double` stays aligned. Reorder largest-first and the holes mostly vanish: 16 bytes.

Three consequences worth internalizing:

- **Field order is a memory decision.** A million `BadLayout` records is 24 MB; `GoodLayout` is 16 MB, and the smaller stride also fits more records per cache line. This is the same instinct behind columnar formats and RocksDB block layout: bytes you do not store are bytes you do not read.
- **Padding is not data.** Its contents are unspecified, it can differ across compilers and ABIs, and writing a raw struct to a file or socket (`write(fd, &record, sizeof record)`) bakes your compiler's layout into a format nobody else can safely read. Serialize field by field for anything that leaves the process.
- **Assignment copies, shallowly.** `struct Point b = a;` copies every member, like a C# struct. But if a member is a `char *`, only the pointer copies; both structs now point at the same characters. That shallow-copy aliasing is Day 2's ownership problem wearing a struct costume: who frees the shared buffer, and exactly once?

Through a pointer, `p->x` is shorthand for `(*p).x` and mutates the original. The example traces both: copy `b` diverges from `a`, pointer `p` changes `a` itself.

## Arrays: contiguous, lengthless, decaying

```c
int scores[5] = {10, 20, 30, 40, 50};
sizeof scores;        // 20: the whole array, where it is declared
sizeof scores[0];     // 4
scores[2];            // 30, defined as *(scores + 2)
```

Indexing *is* pointer arithmetic: `scores[i]` means `*(scores + i)`, scaled by element size. There is no bounds check; `scores[5]` reads the next bytes in memory and the language shrugs (ASan will not).

The decay rule is the one that bites in interviews: pass `scores` to a function and the parameter is an `int *`, not an array. Inside, `sizeof values` is 8 (pointer size), not 20, and the count is simply gone. Hence the universal C signature shape:

```c
static int sum(const int *values, size_t n);
```

Pointer plus length, carried by hand. You have seen this shape in your own stack: RocksDB's `Slice` is exactly a `const char *` plus a size, because the bytes it points at have no terminator and no length of their own. Java arrays and C# arrays store length in the object header; C makes you be the header.

An array of structs strides by `sizeof` the struct, padding included, so `points[2]` is just base + 2 strides. Embedded arrays inside structs (`char name[16]`) put the bytes inside each record; a `char *name` member puts only an address there and the characters live elsewhere, with an owner. Choosing between those is choosing a memory layout and a lifetime, in one line.

## Strings: a char array plus a promise

```c
char name[] = "Yash";         // mutable array, owns 5 bytes: Y a s h '\0'
const char *literal = "Yash"; // pointer to a string literal: do not modify
sizeof name;                  // 5, terminator included
strlen(name);                 // 4, terminator not counted, found by walking
```

`name[0] = 'y'` is fine; writing through `literal` is undefined behavior (literals typically live in read-only memory and segfault). Same characters, completely different storage and rights — the type tells you: array you own vs pointer to borrowed, immutable bytes. `const` in the declaration is you writing that contract down.

Because length is not stored, every string function trusts the `'\0'`. Lose it and `printf("%s", buf)` keeps reading past your buffer until it happens to find a zero byte. That is the buffer-overflow family in one sentence: a length nobody checked, a terminator nobody guaranteed.

The bounded-copy discipline from the example:

```c
char small[6];
int would = snprintf(small, sizeof small, "%s", src);
if (would >= (int)sizeof small) { /* truncated: handle it, do not ignore */ }
```

`snprintf` never writes past the buffer, always terminates (given size > 0), and returns the length it *would* have written, so truncation is detectable instead of silent. `strcpy`/`strcat` do none of that; treat them as banned. (`strncpy` is not the fix either: it may leave the destination unterminated and pads with zeros to the full size.)

## Gotchas

- `sizeof arr / sizeof arr[0]` computes the count only where the array itself is in scope. On a parameter it silently computes pointer-size / element-size (8/4 = 2) and looks plausible while being wrong.
- Comparing strings with `==` compares addresses, not contents. `strcmp(a, b) == 0` compares contents. Two identical literals may or may not share an address; never rely on it.
- A struct with a `char name[16]` member copies the name on assignment; a struct with `char *name` copies only the address. Same syntax, opposite aliasing.
- `char buf[4] = "Yash";` has no room for `'\0'` — legal C, but `buf` is then a char array, not a string, and `%s` on it over-reads.

## Interview Q&A

**Q: Why does field order change struct size?**
Alignment: each member sits at a multiple of its alignment, padding fills the gaps, and tail padding rounds `sizeof` up to the struct's alignment so arrays of the struct keep every member aligned. Largest-first ordering minimizes holes (24 vs 16 bytes in the example).

**Q: What does array decay mean, and what breaks because of it?**
In most expressions an array converts to a pointer to its first element, losing the length. Functions therefore receive pointer plus explicit length, `sizeof` on the parameter gives pointer size, and bounds checking is entirely the caller's job.

**Q: `char s[] = "hi"` vs `char *s = "hi"`?**
The first is a mutable array initialized with a copy, terminator included, owned by you. The second points at a string literal in typically read-only storage; modifying it is undefined behavior. Declare the second `const char *`.

## Practice (~30 min)

From the example README: run `main.c` and predict every `sizeof`/`offsetof` before looking; reorder `BadLayout` yourself and confirm 16; build `struct Record { char name[16]; int score; }` as an array of 3 with `snprintf`-filled names; write `my_strlen` by walking to `'\0'` and an in-place `reverse(char *s)` with two pointers, ASan-clean; then in a scratch copy, modify a string literal and remove a terminator, and read what ASan says.

References: Beej's Guide to C Programming (structs, arrays, strings chapters), K&R *The C Programming Language* ch. 5-6, `man 3 snprintf`, `man 3 strlen`.

Tomorrow, Day 4: a linked list with raw pointers — the first data structure where Day 2 ownership and Day 3 layout meet, node by node.

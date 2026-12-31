---
layout: post
title: "Rust, Day 4: Borrowing and References"
description: "Day 4 of a 10-day complete-beginner Rust series: borrowing and references — & for shared read-only borrows, &mut for exclusive mutable borrows, many readers XOR one writer, and borrows ending at last use — mapped to Java/C# references and ref/in parameters, with a runnable example and small-modification practice."
date: 2026-12-30 11:30:00 -0800
categories: [rust, systems]
tags: [rust, beginner, borrowing, references, systems, interview]
series: rust
series_day: 4
---

# Rust, Day 4: Borrowing and References

{% include series-nav.html %}

Day 4 of my 10-day complete-beginner Rust series (15+ years of Java/C#, zero Rust before this). Day 3 was **ownership**: every value has exactly one owner, assignment moves it, and the owner drops it at scope end. That left an obvious clumsiness — a function that only wanted to *look* at a `String` had to take ownership and hand it back. Today fixes that: **borrowing**.

> **Working code:** [Blog-Demo-Apps/rust/day-04-borrowing-and-references](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/rust/day-04-borrowing-and-references) — a Cargo project plus README with expected output and practice. Verified 2026-12-30: current stable Rust is **1.101.0** (released Dec 24, 2026), **2024 edition** (pinned in `Cargo.toml`). Not compile-tested in the publishing environment (no rustc/cargo there) — docs-checked against the Rust Book ch. 4.2; first `cargo run` is the test.

## Borrowing: lend, don't give

A **reference** is a temporary permission to use a value you do not own. You create one with `&` (read "borrow" or "reference to"):

```rust
fn length(s: &String) -> usize {
    s.len()
}

let message = String::from("borrowing");
let len = length(&message);   // lend a look; ownership stays here
println!("{len}, {message}"); // message still usable — no move
```

Vocabulary: `&String` is the type "reference to a `String`". `usize` is Rust's unsigned size type (what `len()` returns). The function can read the text but cannot change it or free it. When the call returns, the borrow is over and the owner carries on as if nothing happened — because, ownership-wise, nothing did.

The Java/C# cousin is passing an object reference: the callee sees the same object, the caller keeps its variable. The difference is what Rust *forbids*, and that is the whole lesson.

## Two kinds of borrow

Rust splits references into exactly two kinds:

1. **Shared reference `&T`** — read-only. **Many can exist at the same time.** Two readers cannot hurt each other.
2. **Mutable reference `&mut T`** — read-write. **Only one can exist at a time, and no shared references may coexist with it.**

That is the famous rule: **many readers XOR one writer**. If you have done concurrent programming, you already know this shape — it is a read-write lock, except the compiler enforces it at compile time, for every value, with no runtime cost.

```rust
let r1 = &message;   // shared borrow 1
let r2 = &message;   // shared borrow 2 — fine
println!("{r1}, {r2}");
```

And the mutable kind, which changes the caller's value in place — no return value, no move:

```rust
fn shout_in_place(s: &mut String) {
    s.push_str("!");
}

let mut message = String::from("borrowing");
shout_in_place(&mut message);
println!("{message}");  // borrowing!
```

This is the closest cousin of a C# `ref` parameter. The extra Rust rule is exclusivity: while that `&mut` exists, nothing else may look at `message`. In Java, any alias could mutate the object mid-iteration and you would meet `ConcurrentModificationException` at runtime; in Rust, the equivalent program does not compile.

## A borrow ends at its last use

One subtlety that makes real code pleasant: a borrow lasts until its **last use**, not until the closing brace.

```rust
let r = &mut message;
r.push_str("?");
println!("through r: {r}");
// r never used again -> mutable borrow ends here
println!("owner again: {message}");  // fine
```

So the pattern is: borrow, use, done, owner resumes. The compiler tracks where each reference is last touched (this is sometimes called non-lexical lifetimes — just remember "last use").

## The two errors you will meet

Both are in the example, commented out, ready to uncomment one at a time:

```rust
let a = &mut message;
let b = &mut message;  // ERROR: cannot borrow as mutable more than once
println!("{a} {b}");
```

```rust
let reader = &message;
message.push_str("x"); // ERROR: cannot borrow as mutable because
println!("{reader}");  // it is also borrowed as immutable
```

Read those errors as the rule restated: one writer, or many readers, never both. The fix is almost never `clone()` — it is usually reordering so the borrow's last use comes before the mutation, or narrowing what you borrow. (Day 10 gives this a name — lifetimes — gently. Today, "last use" is enough.)

## Traced example

Running the example prints (expected output, in the README):

```text
length = 9, message still mine = borrowing
r1 = borrowing, r2 = borrowing
after shout_in_place: borrowing!
through r: borrowing!?
owner again: borrowing!?
done: borrowing!?
```

Trace the owner: `message` owns the text the entire time. `length` borrows it shared, `r1`/`r2` borrow it shared together, `shout_in_place` borrows it mutably and appends `!`, `r` borrows it mutably and appends `?`. Nobody else ever owns or frees it; it drops when `main` ends, exactly as Day 3 promised.

## Gotchas

1. **Forgetting `&` at the call site** — passing `message` where `&String` is expected moves it (Day 3) or fails to type-check. The `&` is the visible "I am only lending this."
2. **Mutating through a shared borrow** — `&String` cannot `push_str`. If a function needs to change the value, its parameter must say `&mut`, and the caller must pass `&mut` — both sides declare intent.
3. **Holding a borrow across a mutation** — keeping a reader alive while changing the value is the second error above. Shorten the borrow: use the reader earlier, or copy the small piece you need (a `len()`, a `bool`) before mutating.
4. **Reaching for `clone()` to silence the borrow checker** — sometimes right, usually a sign the borrow should just end sooner. Clone is a real heap copy; reordering is free.

## Practice (small modifications, ~20 min)

From the example README: uncomment each error block and read the full compiler message; fix the reader/mutation clash by moving the print above the mutation; change `length` to demand `&mut` and see why a read-only function should not; change what `shout_in_place` appends and predict first; add a third shared reader, then try mutating while it is still alive.

Tomorrow, Day 5: structs and `impl` methods — grouping data together and giving it behavior, the Rust way instead of classes.

<!-- pages rebuild trigger 2026-12-30 -->

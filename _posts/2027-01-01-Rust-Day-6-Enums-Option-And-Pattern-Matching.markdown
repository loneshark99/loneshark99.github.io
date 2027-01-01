---
layout: post
title: "Rust, Day 6: Enums, Option, and Pattern Matching"
description: "Day 6 of a 10-day complete-beginner Rust series: enums are exactly one of several variants, each variant can carry different data, match must handle every variant, and Option replaces null with a value you must handle — with a runnable example and small-modification practice."
date: 2027-01-01 11:30:00 -0800
categories: [rust, systems]
tags: [rust, beginner, enums, option, pattern-matching, systems, interview]
series: rust
series_day: 6
---

# Rust, Day 6: Enums, Option, and Pattern Matching

{% include series-nav.html %}

Day 6 of my 10-day complete-beginner Rust series (15+ years of Java/C#, zero Rust before this). Yesterday's struct was **AND**: a `Rectangle` has a width *and* a height, together. Today is the other half of modeling data: **OR**. A value that is exactly one of several shapes. In Java/C# you reach for a class hierarchy, a type tag, or `null`. Rust has one mechanism for all three: the **enum**, taken apart with **pattern matching**.

> **Working code:** [Blog-Demo-Apps/rust/day-06-enums-option-pattern-matching](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/rust/day-06-enums-option-pattern-matching) — a Cargo project plus README with expected output and practice. Verified 2027-01-01: current stable Rust is **1.101.0** (released Dec 24, 2026), **2024 edition** (pinned in `Cargo.toml`). Not compile-tested in the publishing environment (no rustc/cargo there) — docs-checked against the Rust Book ch. 6; first `cargo run` is the test.

## Enum: exactly one variant

An **enum** defines a type with a fixed set of **variants** — the possible shapes a value of that type can take:

```rust
enum Coin {
    Penny,
    Nickel,
    Dime,
    Quarter,
}

let quarter = Coin::Quarter;
```

So far this is a Java/C# enum. Two differences already: variants are **namespaced** under the type (`Coin::Quarter`, not bare `Quarter`), and — the big one, next section — variants can carry data. Methods attach with `impl`, exactly like structs:

```rust
impl Coin {
    fn value_in_cents(&self) -> u32 {
        match self {
            Coin::Penny => 1,
            Coin::Nickel => 5,
            Coin::Dime => 10,
            Coin::Quarter => 25,
        }
    }
}
```

## match: pattern matching, checked exhaustive

**`match`** compares a value against **patterns** and runs the first **arm** (`pattern => expression`) that fits. It looks like a `switch`, with one guarantee a `switch` does not give you: **exhaustiveness**. The compiler checks that every variant is covered. Delete the `Coin::Dime` arm and the code does not compile. Add a `HalfDollar` variant next month and the compiler points at every `match` that must learn about it. There is no forgotten case and no `default` quietly swallowing a shape you added later — unless you write a catch-all `_` arm yourself, which is exactly why experienced Rust code avoids `_` on enums it owns.

`match` is also an **expression** (Day 2): it produces a value, here the `u32` that `value_in_cents` returns. Every arm must produce the same type.

## Variants carrying data: the part Java/C# enums cannot do

Each variant can carry its own data, with a different shape per variant:

```rust
enum Message {
    Quit,                          // no data
    Move { x: i32, y: i32 },       // named fields, like a struct
    Write(String),                 // one value
    ChangeColor(u8, u8, u8),       // three values, tuple shape
}
```

A `Message` is exactly one of these at a time, and the data travels with the tag — there is no separate `type` field to keep in sync, and no variant can exist with another variant's fields half-filled. In C# this is a sealed class hierarchy with four subclasses, or a discriminated union if you build one. In Rust it is one type definition.

Pattern matching pulls the data back out. Names inside a pattern become new variables bound to the data inside that variant:

```rust
fn describe(msg: &Message) -> String {
    match msg {
        Message::Quit => String::from("quit"),
        Message::Move { x, y } => format!("move to ({}, {})", x, y),
        Message::Write(text) => format!("write: {}", text),
        Message::ChangeColor(r, g, b) => {
            format!("change color to rgb({}, {}, {})", r, g, b)
        }
    }
}
```

Note `&Message`: describing borrows the message read-only (Day 4) instead of consuming it, so the `String` inside `Write` is lent, not moved. And because the match is exhaustive, `describe` can never meet a fifth shape it does not know how to describe.

## Option: null, replaced by a type

Rust has no `null`. "Maybe a value, maybe not" is an ordinary enum from the standard library:

```rust
enum Option<T> {
    None,
    Some(T),
}
```

Vocabulary: **`T`** is a placeholder for the inner type, filled in at each use — `Option<i32>` means "an `i32`, or nothing". (This placeholder mechanism is called **generics**; Day 9 gives it a proper introduction.) `Some` and `None` are used so often they need no `Option::` prefix.

The payoff is in the type system: `Option<i32>` is a **different type** from `i32`, so this does not compile:

```rust
let config_value: Option<i32> = Some(7);
let bad: i32 = config_value; // ERROR: expected i32, found Option<i32>
```

There is no way to use a maybe-value as a value. You must handle the `None` case first, and there are three standard ways, all in the example:

```rust
fn plus_one(x: Option<i32>) -> Option<i32> {
    match x {
        None => None,
        Some(i) => Some(i + 1),
    }
}

if let Some(n) = config_value {          // one pattern only
    println!("config value = {}", n);
}

let missing: Option<i32> = None;
println!("{}", missing.unwrap_or(0));    // fallback for None
```

**`if let`** is `match` for the case where you only care about one pattern: "if this matches `Some(n)`, bind `n` and run the block" — the Rust spelling of C#'s `if (maybe is int n)`. **`unwrap_or`** supplies a fallback for `None` in one call. Compare with `Nullable<T>` / `Optional<T>` in C#/Java: same idea, but in Rust it is not an add-on you opt into per API — it is the only way absence is represented, so every function signature tells you whether absence is possible.

## Traced example

Running the example prints (expected output, in the README):

```text
quarter = 25 cents
total = 41 cents
quit
move to (10, 20)
write: hello
change color to rgb(255, 0, 128)
plus_one(Some(5)) = Some(6)
plus_one(None) = None
config value = 7
missing with fallback = 0
```

Trace it: `quarter.value_in_cents()` matches `Coin::Quarter` and returns 25; the loop sums all four coins, 1 + 5 + 10 + 25 = 41. Each `Message` is matched in `describe` and only its own variant's arm runs, with that variant's data bound to the pattern names. `plus_one(Some(5))` takes the `Some(i)` arm with `i = 5` and wraps 6 back in `Some`; `plus_one(None)` takes the `None` arm and stays `None` — absence propagates instead of crashing. `{:?}` is Debug printing (Day 5 practice): `Option` prints itself as `Some(6)` or `None`. Finally `if let` binds `n = 7`, and `unwrap_or(0)` turns the `None` into the fallback 0.

## Gotchas

1. **Forgetting a variant in `match`** — a compile error, by design. When you add a variant, fix every match the compiler lists; that list is the feature working.
2. **The catch-all `_` arm** — ` _ => ...` makes any match exhaustive, including over variants added later. Convenient, and it silently opts out of the compiler's help. Prefer naming every variant for enums you own.
3. **Using an `Option` as the inner type** — `Option<i32>` is not an `i32`. No cast fixes it; handle `None` with `match`, `if let`, or `unwrap_or`.
4. **`unwrap()` without the `_or`** — `Option::unwrap` panics (crashes the program) on `None`. It exists for cases you have already proven cannot be `None`; as a beginner default, reach for `match` / `if let` / `unwrap_or` instead.
5. **Matching by value moves data** — `match msg` on an owned `Message` moves the `String` out of `Write`. Match on `&msg` (as `describe` does) when you only need to look. Day 3/4 rules still apply inside patterns.
6. **Bare variant names** — it is `Coin::Penny`, not `Penny`. The exception is `Some`/`None`, which are in scope everywhere.

## Practice (small modifications, ~20 min)

From the example README: add a `HalfDollar` variant and meet the non-exhaustive error before fixing it; add it to the `coins` array and predict the new total; add a `Message::Resize` variant and fix `describe` the same way; turn `plus_one` into `plus_ten`, then rewrite it with `x.map(|i| i + 10)`; uncomment the two error lines one at a time and fix the `Option` one three ways — `match`, `if let`, `unwrap_or`.

Tomorrow, Day 7: `Result` and error handling with `?` — the same enum idea applied to "this can fail", replacing exceptions for expected failures.

---
layout: post
title: "Rust, Day 5: Structs and impl Methods"
description: "Day 5 of a 10-day complete-beginner Rust series: structs group named fields into one type, impl blocks attach methods (&self, &mut self) and associated functions like Rectangle::new — a C#/Java class split in two, with no inheritance and no null — with a runnable example and small-modification practice."
date: 2026-12-31 11:30:00 -0800
categories: [rust, systems]
tags: [rust, beginner, structs, impl, methods, systems, interview]
series: rust
series_day: 5
---

# Rust, Day 5: Structs and impl Methods

{% include series-nav.html %}

Day 5 of my 10-day complete-beginner Rust series (15+ years of Java/C#, zero Rust before this). So far every value has been a lone number or `String`, owned by one variable (Day 3) and lent out with `&` / `&mut` (Day 4). Real programs group related values together and give them behavior. In Java/C# that is a **class**. Rust splits the class in two: **data in a `struct`, behavior in an `impl` block**.

> **Working code:** [Blog-Demo-Apps/rust/day-05-structs-and-impl-methods](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/rust/day-05-structs-and-impl-methods) — a Cargo project plus README with expected output and practice. Verified 2026-12-31: current stable Rust is **1.101.0** (released Dec 24, 2026), **2024 edition** (pinned in `Cargo.toml`). Not compile-tested in the publishing environment (no rustc/cargo there) — docs-checked against the Rust Book ch. 5; first `cargo run` is the test.

## Struct: named fields, one type

A **struct** (short for structure) defines a new type made of named **fields**, each with its own type:

```rust
struct Rectangle {
    width: u32,
    height: u32,
}
```

Vocabulary: `u32` is an unsigned 32-bit integer (Day 1). Defining the struct creates nothing — it is a blueprint, like a C# class declaration with only properties. You create an **instance** (one actual rectangle) by naming every field:

```rust
let rect1 = Rectangle {
    width: 30,
    height: 50,
};
println!("rect1 is {} x {}", rect1.width, rect1.height);
```

Two rules Java/C# do not have: **every field must be given a value** (there are no default or `null` fields to forget), and **mutability is all-or-nothing** — `rect1.width = 99` fails unless the whole variable is declared `let mut rect1`. There is no per-field `readonly`; the variable decides.

## impl: behavior, attached separately

Methods do not live inside the struct. They live in an **`impl` block** — read `impl Rectangle` as "here is the implementation for `Rectangle`":

```rust
impl Rectangle {
    fn area(&self) -> u32 {
        self.width * self.height
    }
}

println!("rect1 area = {}", rect1.area());
```

The first parameter, **`&self`**, is the giveaway that this is a **method**: it borrows the rectangle it was called on, read-only — exactly the shared borrow from Day 4, just spelled `self` instead of a named parameter. Dot syntax (`rect1.area()`) passes `&rect1` automatically, and ownership stays with `rect1`.

That one parameter slot has three settings, and they are Day 3/4 in disguise:

1. **`&self`** — read-only borrow. The method can look, not change.
2. **`&mut self`** — mutable borrow. The method can change the value; the caller must have declared the variable `mut`. Example in the code: `scale(&mut self, factor)`.
3. **`self`** — takes ownership (consumes the value). Not used today; you will meet it when a type transforms into another type.

In C# this choice is invisible — every instance method can mutate everything. In Rust the signature itself tells you, before you read the body, whether a call can change your value. That is the Day 4 rule paying rent.

## Associated functions: the constructor pattern

A function in an `impl` block **without** `self` is an **associated function**. It belongs to the type, not to an instance, and you call it with `::`:

```rust
impl Rectangle {
    fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }
}

let rect2 = Rectangle::new(10, 40);  // C#: new Rectangle(10, 40)
```

Vocabulary: **`Self`** (capital S) means "the type this `impl` is for" — here, `Rectangle`. `Self { width, height }` uses **field shorthand**: when the variable name matches the field name, you write it once instead of `width: width`. Rust has no `new` keyword and no constructors; by convention, an associated function named `new` that builds and returns `Self` is the constructor. Because it is just a function, it can validate, normalize, or refuse — there is no half-initialized object state to defend.

## Struct update syntax — and a Day 3 trap

You can build an instance from another one, overriding some fields:

```rust
let rect3 = Rectangle {
    height: 20,
    ..rect1   // fill the remaining fields from rect1
};
```

`..rect1` means "take the rest from `rect1`". Here `width` is a `u32`, which is `Copy`, so `rect1` stays fully usable. But if a field were a `String`, this would **move** it out of `rect1` (Day 3), and using `rect1` afterward would not compile. Practice task 5 makes you meet that error on purpose.

## Traced example

Running the example prints (expected output, in the README):

```text
rect1 is 30 x 50
rect1 area = 1500
rect1 can hold rect2: true
rect3 is 30 x 20, area = 600
rect4 scaled: 6 x 8, area = 48
```

Trace it: `rect1` is built field-by-field; `area()` borrows it shared and returns 30 × 50. `rect2` comes from `Rectangle::new(10, 40)`, and `can_hold(&rect2)` borrows both rectangles read-only to compare. `rect3` copies `width` from `rect1` and overrides `height`. `rect4` starts 3 × 4, `scale(2)` borrows it mutably and doubles both fields in place — no return value needed. Each rectangle is owned by its variable and dropped at the end of `main`, exactly as Day 3 promised. And note what is absent: no inheritance (a `Square` would not extend `Rectangle`; Day 9 traits are the reuse mechanism), and no `null` rectangle to check for.

## Gotchas

1. **Missing a field at creation** — `Rectangle { width: 5 }` does not compile. That is a feature: an instance is always complete.
2. **Mutating through a non-`mut` variable** — field assignment and `&mut self` methods both need `let mut`. The error says "cannot borrow as mutable" — same Day 4 rule, new costume.
3. **`.` vs `::`** — methods on an instance use dot (`rect1.area()`); associated functions on the type use `::` (`Rectangle::new(..)`). Mixing them up gives a clear error.
4. **Printing the whole struct** — `println!("{}", rect1)` fails: Rust does not guess how to display your type. Add `#[derive(Debug)]` above the struct and print with `{:?}`; **derive** means the compiler writes that printing code for you. Practice task 3 walks through it.
5. **Struct update moving a field** — `..rect1` with a `String` field moves it. Copy types (`u32`, `bool`, `f64`) are fine; owned types follow Day 3.

## Practice (small modifications, ~20 min)

From the example README: add a `perimeter` method and predict before running; add a `square` associated function and try calling it with `.` to see the error; uncomment the three error lines one at a time and fix the printing one with `#[derive(Debug)]` + `{:?}`; flip `can_hold` to `>=` and predict the equal-size result; add a `name: String` field, fix every creation site the compiler flags, then retry struct update syntax and name the Day 3 rule that bites.

Tomorrow, Day 6: enums, `Option`, and pattern matching — how Rust models "one of several shapes" and replaces `null` with a value you must handle.

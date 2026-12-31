---
layout: post
title: "Rust, Day 3: Ownership and Move, Gently"
description: "Day 3 of a 10-day complete-beginner Rust series: ownership and move — one owner per value, why assigning a String invalidates the old variable, clone() vs Copy types, moving into functions, and drop at scope end — mapped to Java/C# garbage collection, with a runnable example and small-modification practice."
date: 2026-12-30 11:30:00 -0800
categories: [rust, systems]
tags: [rust, beginner, ownership, move, systems, interview]
series: rust
series_day: 3
---

# Rust, Day 3: Ownership and Move, Gently

{% include series-nav.html %}

Day 3 of my 10-day complete-beginner Rust series (15+ years of Java/C#, zero Rust before this). Day 1 was `cargo` and variables, Day 2 functions and expressions. Today is the idea Rust is famous for: **ownership**. It is also the idea that replaces the garbage collector you know from Java/C# — so let us go slowly, with every term defined.

> **Working code:** [Blog-Demo-Apps/rust/day-03-ownership-and-move](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/rust/day-03-ownership-and-move) — a Cargo project plus README with expected output and practice. Verified 2026-12-29: current stable Rust is **1.101.0** (released Dec 24, 2026), **2024 edition** (pinned in `Cargo.toml`). Not compile-tested in the publishing environment (no rustc/cargo there) — docs-checked against the Rust Book ch. 4.1; first `cargo run` is the test.

## The problem ownership solves

In Java/C#, many variables can point at one object, and the **garbage collector** (GC) frees it sometime after the last reference goes away. Convenient, but the freeing time is not yours to choose, and the GC costs pauses and memory headroom. In C, you call `free()` yourself — full control, and full responsibility for double-frees and use-after-free bugs.

Rust's answer: **every value has exactly one owner** — one variable responsible for it. When that owner goes out of **scope** (the region between braces where a variable is usable), the value is **dropped**: freed automatically, right at the closing brace. No GC, no manual `free()`, and the freeing point is deterministic — like C# `using` / Java try-with-resources, except it applies to *every* value, not just ones you remembered to wrap.

Three rules, that is all of ownership:

1. Each value has one owner.
2. There is only ever one owner at a time.
3. When the owner goes out of scope, the value is dropped.

## Move: assignment transfers ownership

```rust
let s1 = String::from("hello");
let s2 = s1;              // ownership MOVES s1 -> s2
println!("s2 = {s2}");
// println!("s1 = {s1}"); // compile error: borrow of moved value
```

Vocabulary: `String` is owned, growable text. Its characters live on the **heap** (memory Rust allocates for data whose size is not fixed at compile time); the variable itself holds a pointer, a length, and a capacity. `String::from("hello")` builds one from a string literal.

In Java, `s2 = s1` copies the reference: both variables point at the same object, both stay usable, GC sorts it out. In Rust, `let s2 = s1;` **moves** ownership: `s2` is now the one owner, and `s1` is invalid from that line on. Using `s1` afterward is a *compile* error — "borrow of moved value" — not a runtime crash, not a dangling pointer. The compiler is enforcing rule 2.

Why not just copy the text? Because copying heap data costs time and memory, and Rust refuses to hide that cost inside a plain-looking assignment. If you want a copy, you write it:

```rust
let original = String::from("rust");
let copied = original.clone();  // explicit deep copy; both usable
```

`clone()` copies the heap text too. The cost is visible in the code, where a reviewer can see it. That visibility is a recurring Rust theme: expensive things look expensive.

## Copy types: the exception for small plain values

```rust
let x = 5;
let y = x;
println!("x = {x}, y = {y}");  // both fine
```

Integers, bools, chars, floats — small fixed-size values that live entirely on the **stack** (the fast, fixed-size memory for local variables) with no heap data — are **Copy** types: assignment copies them, both variables stay usable, exactly like Java/C# value types. `String` is not Copy because it owns heap data; copying it silently would be the hidden cost above. Rule of thumb for now: plain numbers/bools/chars copy, things that own heap data move.

## Moving into functions (and back)

Passing a `String` to a function moves ownership into that function:

```rust
fn take_and_give_back(s: String) -> String {
    println!("inside function, I own: {s} ({} bytes)", s.len());
    s   // ownership moves back out as the return value
}

let message = String::from("ownership");
let message = take_and_give_back(message);  // moved in, moved back
println!("back in main: {message}");
```

If the function did not return it, `message` would be gone after the call — the function would drop it at its own closing brace. Returning it hands ownership back. This works, but handing ownership back and forth just so a function can *look* at a value is clumsy. Tomorrow, Day 4, is **borrowing**: lending a value out temporarily without giving up ownership. Today, just notice the move in and the move out.

A function can also take ownership, change the value, and return it — `mut` on the parameter means "I may modify what I own":

```rust
fn shout(mut s: String) -> String {
    s.push_str("!");  // append text to the String
    s
}
```

## Scope end is drop time

```rust
{
    let temp = String::from("only inside this block");
    println!("temp = {temp}");
} // temp dropped here — freed at this brace, every run, no GC timing
```

That brace is a guarantee you can reason about: after it, the memory is back. For systems code (the reason Rust exists), deterministic freeing with no collector is the whole point.

## Traced example

Running the example prints (expected output, in the README):

```text
s2 = hello
original = rust, copied = rust
x = 5, y = 5
inside function, I own: ownership (9 bytes)
back in main: ownership
after shout: ownership!
temp = only inside this block
done: s2 still owned here = hello
```

Trace the owners: `"hello"` is owned by `s1`, then `s2` — one owner at every instant. `"ownership"` is owned by `message`, moves into `take_and_give_back`, moves back, moves into `shout`, and returns as `"ownership!"`. At no point do two variables own the same text, and at no point does anything leak: each value drops when its owner leaves scope.

## Gotchas

1. **Using a moved variable** — the "borrow of moved value" error. Fix by using the new owner, `clone()`-ing, or (tomorrow) borrowing.
2. **Expecting Java semantics** — assignment of heap-owning types does not alias in Rust. There is no second reference quietly sharing the object.
3. **Forgetting `mut`** — modifying an owned value (`push_str`) needs a `mut` variable or parameter.
4. **`clone()` everywhere** — it compiles, but each clone is a real heap copy. Reach for it deliberately, not as a reflex to silence the compiler.

## Practice (small modifications, ~20 min)

From the example README: uncomment the `s1` print and read the full moved-value error, then fix it with `clone()`; swap the `i32` for a `String` and watch Copy become move; change what `shout` appends and predict first; remove `mut` and read that error; move the `temp` print outside its block and see scope enforced.

Tomorrow, Day 4: borrowing and references — how to let a function look at your value without taking it away.

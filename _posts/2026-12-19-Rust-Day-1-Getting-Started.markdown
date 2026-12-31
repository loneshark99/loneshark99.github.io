---
layout: post
title: "Rust, Day 1: Getting Started"
description: "Day 1 of a 10-day complete-beginner Rust series: cargo new, println!, variables and mutability, basic types — every term defined, mapped to C#/Java equivalents, with a runnable example and small-modification practice."
date: 2026-12-19 13:50:00 -0800
categories: [rust, systems]
tags: [rust, beginner, cargo, systems, interview]
series: rust
series_day: 1
---

# Rust, Day 1: Getting Started

{% include series-nav.html %}

This is Day 1 of a 10-day Rust series, and I am a **complete beginner** at Rust — 15+ years of Java and C#, zero Rust. So this series starts at zero, defines every term, and maps each idea to the C#/Java equivalent I already know. Ownership and borrowing come later, after the basics; no async, no FFI in these 10 days.

> **Working code:** [Blog-Demo-Apps/rust/day-01-getting-started](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/rust/day-01-getting-started) — a Cargo project plus README with setup, expected output, and practice. Verified 2026-12-19: current stable Rust is **1.100.1**, **2024 edition** (default since 1.85). Not compile-tested in the publishing environment (no rustc/cargo there) — docs-checked against the Rust Book; first `cargo run` is the test.

## The toolchain, in C#/Java terms

- **rustup** installs and updates Rust — think of it as the SDK manager.
- **rustc** is the compiler (like `csc`/`javac`).
- **cargo** is build tool + package manager + test runner in one — `dotnet` CLI and Maven/Gradle territory. A **crate** is a package/project; `Cargo.toml` is the project file (`.csproj`/`pom.xml`).

```sh
cargo new hello_rust   # scaffolds Cargo.toml + src/main.rs
cd hello_rust
cargo run              # builds and runs: Hello, world!
```

## Hello, variables

```rust
fn main() {
    println!("Hello, Rust!");

    let name = "Yash";        // immutable by default, type inferred
    let years_java = 15;      // i32 by default
    println!("{name} has {years_java} years of Java/C# behind him");

    let mut counter = 0;      // `mut` = allowed to change
    counter += 1;
    println!("counter = {counter}");
}
```

Three things to notice:

1. **`println!` has a `!`** — it is a *macro* (code that generates code at compile time), not a function. The `{name}` interpolation inside the string is like C# `$"{name}"`.
2. **Immutable by default.** `let` without `mut` cannot be reassigned — the opposite default from Java/C#. This is Rust's whole personality in miniature: the safe thing is the default, opting into mutation is explicit.
3. **Types are inferred but static.** `years_java` is an `i32` forever; Rust just saves you typing it. Like C# `var`, not like Python.

## Basic types, no silent conversions

```rust
let price: f64 = 19.99;
let quantity: i64 = 3;
let total = price * quantity as f64;   // explicit cast with `as`
let is_beginner: bool = true;
let initial: char = 'Y';               // Unicode scalar, 4 bytes
```

Java would widen `quantity` to `double` silently. Rust refuses: `price * quantity` is a compile error, and you write `as f64` to say you meant it. Annoying on day 1, valuable forever — a whole class of numeric bugs becomes a compiler message.

**Shadowing** is the last Day 1 idea: `let spaces = "   "; let spaces = spaces.len();` re-declares the name with a new type. It is not mutation; it is a new binding reusing the name, and Rust code does it constantly.

## Practice (small modifications, ~20 min)

From the example README: change the values, remove `mut` and read the full compiler error (Rust errors teach — read them like a tutor, not a scolding), add a shadowed variable, and try the multiplication without `as f64` to see the conversion error.

Tomorrow, Day 2: functions, expressions, and control flow (`if`/`loop`/`for`) — including the idea that almost everything in Rust is an expression that returns a value.

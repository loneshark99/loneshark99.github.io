---
layout: post
title: "Rust, Day 2: Functions, Expressions, and Control Flow"
description: "Day 2 of a 10-day complete-beginner Rust series: functions, the expression-vs-statement distinction (the semicolon rule), if as a value, loop/break with a value, while, and for over ranges and arrays — mapped to C#/Java, with a runnable example and small-modification practice."
date: 2026-12-20 11:30:00 -0800
categories: [rust, systems]
tags: [rust, beginner, functions, control-flow, systems, interview]
series: rust
series_day: 2
---

# Rust, Day 2: Functions, Expressions, and Control Flow

{% include series-nav.html %}

Day 2 of my 10-day complete-beginner Rust series (15+ years of Java/C#, zero Rust before this). Day 1 was `cargo`, `println!`, variables, and basic types. Today: functions and control flow — and the one idea that makes Rust code look different from Java/C#: **almost everything is an expression that returns a value**.

> **Working code:** [Blog-Demo-Apps/rust/day-02-functions-expressions-control-flow](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/rust/day-02-functions-expressions-control-flow) — a Cargo project plus README with expected output and practice. Verified 2026-12-20: current stable Rust is **1.100.1**, **2024 edition** (pinned in `Cargo.toml`). Not compile-tested in the publishing environment (no rustc/cargo there) — docs-checked against the Rust Book ch. 3; first `cargo run` is the test.

## Functions: types always written, last expression wins

```rust
fn add(a: i32, b: i32) -> i32 {
    a + b
}
```

- `fn` declares a function; `-> i32` is the return type. Parameter types are **never** inferred — unlike `let` on Day 1, you always write them. (Java/C# make you write them too; Rust just refuses to guess here on principle.)
- There is no `return` and no semicolon. The **last expression** in the body is the return value.

That semicolon is the whole lesson. An **expression** produces a value (`a + b`, `if ... { } else { }`, a block). A **statement** does something and produces nothing. Adding `;` turns an expression into a statement, so `a + b;` returns `()` — Rust's "nothing" type, like `void` except it is a real value the compiler names in errors: *"mismatched types: expected `i32`, found `()`"*. Every Rust beginner meets that error; now you know it is the semicolon talking.

## `if` is a value, not just a branch

In Java/C#, `if` is a statement; the ternary `cond ? x : y` is the only conditional that yields a value. In Rust, `if` itself yields one:

```rust
fn grade(score: i32) -> &'static str {
    if score >= 90 {
        "A"
    } else if score >= 75 {
        "B"
    } else {
        "keep practicing"
    }
}

let label = if is_even(10) { "even" } else { "odd" };
```

Two rules: the condition must be a `bool` (no truthy integers, no parentheses needed around it), and **both arms must produce the same type** — `grade` cannot return `"A"` in one arm and `42` in another. The mental-model shift: instead of declaring a variable and assigning it inside branches (the Java pattern, with its uninitialized-variable hazards), you assign the result of the logic directly.

(`&'static str` is a string literal that lives for the whole program — Day 3-4 territory; for now, read it as "a string constant".)

## Loops: `loop`, `while`, `for`

```rust
let mut attempts = 0;
let found = loop {
    attempts += 1;
    if attempts == 3 {
        break attempts * 10;   // break carries a value out of the loop
    }
};                             // found == 30

let mut countdown = 3;
while countdown > 0 {          // the familiar condition-checked loop
    println!("countdown {countdown}");
    countdown -= 1;
}

for n in 1..=4 { /* 1, 2, 3, 4 — ..= includes the end; 1..4 stops at 3 */ }
for score in [82, 95, 67] { /* values directly, like Java for-each */ }
```

- **`loop`** is `while (true)` with a superpower: `break value` makes the whole loop an expression. Retry-until-success code returns its result instead of mutating an outer variable.
- **`while`** is exactly what you expect from Java/C#.
- **`for`** only iterates over things — ranges (`1..=4`), arrays, collections. There is **no** C-style `for (int i = 0; i < n; i++)` in Rust, and no `++`/`--` operators either; `i += 1` is the spelling. Coming from Java, this removes a whole category of off-by-one and index bugs by construction.

## Traced example

Running the example prints (expected output, in the README):

```text
add(2, 3) = 5
is_even(7) = false
grade(82) = B
10 is even
loop broke with 30 after 3 attempts
countdown 3
countdown 2
countdown 1
sum 1..=4 = 10
score 82 -> B
score 95 -> A
score 67 -> keep practicing
```

Trace the `loop`: `attempts` goes 1, 2, 3; at 3, `break attempts * 10` exits carrying `30`, which lands in `found`. No flag variable, no post-loop assignment — the loop *is* the computation.

## Gotchas

1. **The stray semicolon** on a return expression → `found ()` error. First thing to check.
2. **`1..4` vs `1..=4`** — exclusive vs inclusive end. Predict before you run.
3. **Mismatched `if` arms** — both sides same type, always.
4. **No `++`** — write `+= 1`.

## Practice (small modifications, ~20 min)

From the example README: add the semicolon to `add` and read the full error; switch `1..=4` to `1..4` and predict the sum first; write a `square` function and use it in the `for` loop; break the `grade` arm types on purpose; change what `loop` breaks with.

Tomorrow, Day 3: ownership and move, gently — the idea Rust is famous for, and how it replaces the garbage collector you know from Java/C#.

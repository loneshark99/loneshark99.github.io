---
layout: post
title: "C, Day 4: Linked List with Raw Pointers"
description: "Day 4 of a 10-day C refresher series: a singly linked list from raw pointers only, the Node** pointer-to-pointer idiom that removes head special cases, in-place reversal traced, save-next-before-free, and why arrays usually win anyway, plus practice."
date: 2027-01-01 07:30:00 -0800
categories: [c, systems]
tags: [c, linked-list, pointers, memory, linux, systems, interview]
series: c
series_day: 4
---

# C, Day 4: Linked List with Raw Pointers

{% include series-nav.html %}

Day 1: a pointer is an address plus a type. Day 2: heap blocks have exactly one owner who frees exactly once. Day 3: a struct is a layout you can measure. Today those three meet in the first real data structure: a linked list. In Java and C# you have used `LinkedList` without thinking about what a node costs or who owns it. In C there is no list type, no node type, and no owner except the pointers you maintain yourself. That is the whole lesson, and it is also why the Linux kernel, RocksDB internals, and every allocator free-list are built out of exactly this shape.

> **Working code:** [Blog-Demo-Apps/c/day-04-linked-list-raw-pointers](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/c/day-04-linked-list-raw-pointers) — `main.c` (`push_front`, `push_back`, `delete_first`, in-place `reverse`, `free_list`, all with the pointer-to-pointer idiom) and a README with build commands, expected output, and practice. Verified 2027-01-01: **C23 (ISO/IEC 9899:2024)** is the current standard, `-std=c23`. Compile-tested and run 2027-01-01 with clang 23.1.8 (`-std=c23 -Wall -Wextra -pedantic`, no warnings) and gcc 13.3.0 (`-std=c2x`, GCC 13 spelling of the same mode) plus AddressSanitizer/UBSan, clean.

Today's question:

> **In Java, `list.add(x)` and `list.remove(x)` just work, head or middle. What am I actually maintaining in C, and why does deleting the head keep needing a special case in naive code?**

## The model answer

> A singly linked list is heap nodes linked by addresses: `struct Node { int value; struct Node *next; };`. The head pointer owns the chain, each node's `next` owns the rest, and `NULL` ends it; an empty list is just `head == NULL`. Any function that can change the head must take `Node **head`, because `Node *head` is a copy and assigning to the copy changes nothing for the caller. The pointer-to-pointer walk, `slot = &(*slot)->next`, always points at the pointer that points at the current node, so insert and delete at the head, middle, and tail become one code path with no special case and no dummy node. Every removal saves `next` before `free`, splices around the victim first, and frees exactly once. The cost model is the catch: each node is a separate allocation scattered on the heap, so traversal is pointer chasing through cache misses, which is why contiguous arrays usually beat linked lists in practice even where list insert asymptotics look better.

## The node, and what it costs

```c
struct Node {
    int value;
    struct Node *next;  // a struct cannot contain itself,
                        // but it can contain a pointer to itself
};
```

From the example trace (x86-64 Linux): `sizeof Node = 16`. Four bytes of `int`, four bytes of padding (Day 3), eight bytes of `next`. So storing one `int` per node costs 16 bytes before allocator overhead, and the nodes are wherever `malloc` put them, not next to each other. Compare Day 3's array: four `int`s in 16 contiguous bytes, one cache line, prefetchable. Hold that thought; it decides when a list is the right tool.

Ownership is a chain of single owners, exactly Day 2's rule applied recursively. `head` owns node 1, node 1's `next` owns node 2, and so on. There is no reference count and no garbage collector: if you overwrite the only pointer to a node without freeing it, it leaks; if two pointers both think they own it and both free, that is a double-free. The list invariant is the contract that keeps this straight.

## Why `Node **` — the missing `ref`

```c
static int push_front(struct Node **head, int value)
{
    struct Node *node = malloc(sizeof *node);
    if (node == nullptr) return 0;
    node->value = value;
    node->next = *head;  // new node adopts the old chain
    *head = node;        // caller's head now owns the new node
    return 1;
}
```

C passes everything by value, pointers included. `push_front(Node *head, ...)` receives a copy of the address; `head = node;` inside rewrites only the copy, and the caller's head still points at the old first node while the new node leaks. You know this bug from C#: it is forgetting `ref`. `Node **` is "pointer to the caller's pointer," so `*head = node` writes through to the caller's variable. Every mutating list function in the example takes `Node **head` for this reason, and `push_front` is O(1) because prepending touches nothing else.

## Pointer-to-pointer: deleting without a special case

Naive delete tracks `prev` and `cur`, then needs a separate branch when the victim is the head because there is no `prev`. The example uses the idiom Linus Torvalds famously prefers over special cases:

```c
static int delete_first(struct Node **head, int value)
{
    struct Node **slot = head;
    while (*slot != nullptr && (*slot)->value != value) {
        slot = &(*slot)->next;
    }
    if (*slot == nullptr) return 0;   // not found
    struct Node *victim = *slot;
    *slot = victim->next;             // splice around it first
    free(victim);                     // then free, exactly once
    return 1;
}
```

Trace it on `10 -> 30 -> 40 -> NULL`, deleting 10. `slot` starts at `&head`, so `*slot` is the 10-node and its value matches immediately. `victim` is the 10-node, `*slot = victim->next` writes the 30-node's address directly into `head`, then `free` releases the 10-node. Deleting 40 instead: `slot` advances to `&node30->next`, then `&node30->next` still holds 40, match, `*slot = NULL`, free. Same three lines. `slot` never points at a node; it points at the *pointer slot* that refers to a node, and that is why head, middle, and tail collapse into one path. `push_back` uses the same walk to land on the `NULL` slot, whether that slot is `head` itself (empty list) or the last node's `next`.

The example output, traced end to end:

```text
built:    10 -> 20 -> 30 -> 40 -> NULL
length=4 sizeof Node=16 (int + padding + next*)
delete 20: removed
after:    10 -> 30 -> 40 -> NULL
delete 99: missing
delete head 10: removed
after:    30 -> 40 -> NULL
reversed: 40 -> 30 -> NULL
after free_list: head is NULL, length=0
```

## Reverse: three pointers and an invariant

```c
static void reverse(struct Node **head)
{
    struct Node *prev = nullptr;
    struct Node *cur = *head;
    while (cur != nullptr) {
        struct Node *next = cur->next;  // save before overwriting
        cur->next = prev;
        prev = cur;
        cur = next;
    }
    *head = prev;
}
```

State the invariant and the code writes itself: at the top of each iteration, `prev` is the already-reversed prefix and `cur` is the untouched rest. The one unforgivable mistake is overwriting `cur->next` before saving it; the rest of the list becomes unreachable, leaked, and unrecoverable. No allocation, O(n) time, O(1) extra space. This is the interview version, and it is the same save-next-first discipline as freeing.

## Freeing: save next, then free, then null the head

```c
while (cur != nullptr) {
    struct Node *next = cur->next;
    free(cur);
    cur = next;
}
*head = nullptr;
```

`free(cur); cur = cur->next;` reads `next` out of freed memory: heap-use-after-free, caught instantly by ASan (try it in the practice). And after the loop, `*head = nullptr` matters: a head still holding the old address is a dangling pointer, and the next innocent traversal walks into freed heap. In C# the GC makes both bugs impossible; in C the discipline is the feature, because it is also what lets you build allocators, free-lists, and intrusive lists where nodes are embedded in other structs instead of allocated separately. The Linux kernel's `list_head` is exactly that: the link lives inside your struct, one node can sit on several lists at once, and there is no separate node allocation at all. When you see a free-list inside a memory pool or a queue of pending writes in a storage engine, this is the shape underneath.

## Gotchas

- Passing `Node *head` to a function that assigns `head = ...` and expecting the caller to see it. It will not. That is the `Node **` rule.
- Losing the chain: `head = head->next` without freeing the old head leaks it; `free(head)` without saving `next` loses the rest.
- `push_back` is O(n) here. A tail pointer makes it O(1) but adds a second pointer every mutation must keep consistent, including delete and reverse. That trade, speed for invariants, is most of data-structure design.
- Middle insert is O(1) only once you already hold the node. Finding it is O(n) pointer chasing through scattered heap blocks, so for most workloads a dynamic array (your `List<T>` / `ArrayList`) wins on cache locality despite O(n) middle insert. Linked lists earn their place when you hold nodes directly: LRU caches, free-lists, intrusive kernel lists, splice-heavy queues.
- Comparing or printing nodes by value vs address: two nodes with value 30 are different nodes. Identity in C is the address.

## Interview Q&A

**Q: Why does delete need `Node **` or a dummy head?**
Because deleting the head changes the caller's head pointer, and C passes pointers by value. `Node **` lets you write through to the caller's variable; the pointer-to-pointer walk then handles head, middle, and tail identically. A dummy head node achieves the same uniformity by guaranteeing a `prev` always exists, at the cost of a wasted node.

**Q: Reverse a singly linked list in place. Complexity?**
Three pointers, prev/cur/next, save next before rewiring `cur->next = prev`. O(n) time, O(1) extra space, no allocation. Invariant: prev is the reversed prefix, cur is the rest.

**Q: When is a linked list actually faster than an array?**
When you already hold the node and splice around it in O(1) without moving other elements, or when nodes must stay at stable addresses while the structure changes: LRU lists, allocator free-lists, intrusive lists. For scan-heavy work, array contiguity and prefetching usually win despite worse insert asymptotics.

## Practice (~30 min)

From the example README: trace `delete_first(&head, 10)` on paper, naming what `slot` points at each iteration; add `contains` and `find` with correct `const`; add a tail pointer for O(1) `push_back` and list what delete/reverse must fix up; in a scratch copy, break `free_list` into `free(cur); cur = cur->next;` and read the ASan heap-use-after-free report; then reverse from memory stating the invariant out loud.

References: Beej's Guide to C Programming (linked lists chapter), K&R *The C Programming Language* ch. 6, `man 3 malloc`.

Tomorrow, Day 5: file I/O and file descriptors — where the pointer discipline meets the kernel, and an `int` becomes a handle to an open file.

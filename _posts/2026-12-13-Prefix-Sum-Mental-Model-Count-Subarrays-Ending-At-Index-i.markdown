---
layout: post
title: "The Prefix Sum Mental Model: Count Valid Subarrays Ending at Index i"
description: "Why fixing the right endpoint i and querying past prefix states in O(1) is the exact shift that turns O(n^2) subarray counting into O(n) without double-counting."
date: 2026-12-13 12:15:00 -0800
categories: [csharp, algorithms]
tags: [csharp, algorithms, prefix-sum, hash-map, subarray, interview-prep, mental-model]
---

# The Prefix Sum Mental Model: Count Valid Subarrays Ending at Index `i`

When people first learn **Prefix Sum + Hash Map** for counting subarrays (like *Subarray Sum Equals K*), the code is only 10 lines long—yet it often feels like magic until one core mental model clicks:

> **Every subarray has one unique ending index `i`.**

Therefore, counting *all* valid subarrays in an array of length `n` is the exact same thing as:

```text
Total = sum over i = 0 .. n - 1 of (valid subarrays ending at index i)
```

That single shift in perspective is what drops the runtime from **`O(n²)`** to **`O(n)`**:

* **Brute force (`O(n²)`):** Fix the ending index `i`, then scan backward through every possible starting index `j <= i` to check if `sum(j..i) == k`.
* **Prefix sum + map (`O(n)`):** Fix the ending index `i`, then ask the hash map in **`O(1)`**: *"How many earlier starting points make the subarray ending right here equal `k`?"*

---

## Why Nothing Is Double-Counted or Missed

Because each iteration `i` **only** counts subarrays whose right endpoint is `i`:

* Two different iterations `i₁ != i₂` look at completely disjoint sets of subarrays (a subarray cannot end at two different indices).
* Sweeping `i` from `0` to `n - 1` covers every possible right endpoint.

So accumulating `count += seen` as `i` moves left-to-right **guarantees you count every valid subarray exactly once**—no duplicates, and nothing missed.

---

## Turning the Question Into `O(1)` Math

Let `prefix[i]` be the running sum of `nums[0..i]`. A subarray `nums[j..i]` ending at `i` has sum:

```text
sum(j..i) = prefix[i] - prefix[j - 1]
```

Setting `sum(j..i) == k` and rearranging gives:

```text
prefix[j - 1] = prefix[i] - k
```

So at index `i`, the question *"How many subarrays ending at `i` sum to `k`?"* becomes:

> **"How many times have we already seen the prefix sum `prefix - k` before index `i`?"**

---

## Clean C# Implementation

```csharp
public static int SubarraySumEqualsK(int[] nums, int k)
{
    // Empty prefix (before index 0) has sum 0 once,
    // which lets subarrays starting at index 0 be counted.
    var freq = new Dictionary<int, int> { [0] = 1 };

    int prefix = 0;
    int count = 0;

    foreach (int x in nums)
    {
        prefix += x;

        // 1. Ask the past: how many valid subarrays end RIGHT HERE?
        if (freq.TryGetValue(prefix - k, out int seen))
            count += seen;

        // 2. Record current prefix for future ending indices
        freq[prefix] = freq.GetValueOrDefault(prefix) + 1;
    }

    return count;
}
```

### Two Details That Matter

1. **Seed `freq[0] = 1`:** Represents the empty prefix before index `0`. If `prefix == k` at index `i`, then `prefix - k == 0` finds that `1` and counts the entire prefix `nums[0..i]`.
2. **Query *before* inserting `prefix`:** Always look up `prefix - k` before adding the current `prefix` to `freq`. Otherwise, when `k == 0`, the current index would match itself and falsely count an empty subarray.

---

## Step-by-Step Trace (`nums = [1, 2, 1, 2], k = 3`)

| `i` | `nums[i]` | `prefix` | Need (`prefix - 3`) | `seen` in `freq` | Subarrays ending at `i` | Running `count` | `freq` after step |
| --- | --- | --- | --- | --- | --- | --- | --- |
| — | — | `0` | — | — | — | `0` | `{0: 1}` |
| `0` | `1` | `1` | `-2` | `0` | none | `0` | `{0: 1, 1: 1}` |
| `1` | `2` | `3` | `0` | `1` | `[1, 2]` | `1` | `{0: 1, 1: 1, 3: 1}` |
| `2` | `1` | `4` | `1` | `1` | `[2, 1]` | `2` | `{0: 1, 1: 1, 3: 1, 4: 1}` |
| `3` | `2` | `6` | `3` | `1` | `[1, 2]` | `3` | `{0: 1, 1: 1, 3: 1, 4: 1, 6: 1}` |

Total = `0 + 1 + 1 + 1 = 3` (`[1, 2]` at `i=1`, `[2, 1]` at `i=2`, `[1, 2]` at `i=3`).

---

## Same 3-Step Loop Across Every Prefix-State Problem

This **"fix the right endpoint `i`, query the past in `O(1)`"** framing is the exact same trick behind almost every prefix-state problem. Every one of them runs the same 3-step loop at each ending index `i`:

1. **Update** your running state (the *"odometer"*).
2. **Query** the map in `O(1)` for the past state that forms a valid subarray ending at `i`.
3. **Save** the current state into the map.

Only **three details** change from problem to problem: what the odometer tracks, what you look up, and whether the map stores a **count** (for *"how many"*) or the **earliest index** (for *"longest"*):

| Problem | Running State (Odometer) | Query at Index `i` | Map Stores | Initial Map |
| --- | --- | --- | --- | --- |
| **Count subarrays with sum `= k`** | `sum` | `sum - k` | `state → frequency` | `{ 0: 1 }` |
| **Count subarrays divisible by `k`** | `rem = ((sum % k) + k) % k` | `rem` (exact match) | `rem → frequency` | `{ 0: 1 }` |
| **Longest subarray with equal 0s & 1s** | `balance` (`+1` / `-1`) | `balance` (exact match) | `balance → first index` | `{ 0: -1 }` |
| **Count subarrays with XOR `= k`** | `xor` | `xor ^ k` | `xor → frequency` | `{ 0: 1 }` |

> **In short:** **count** problems store **frequency** (to add up *how many*), while **longest** problems store **first index** (to subtract *how far*).

Once you stop trying to find *both* endpoints at once and instead ask **"how many valid subarrays end at `i`?"**, the entire prefix-sum + hash-map family collapses into one pattern.

---

## Visual Cheat Sheet: One Pattern, Many Ways to Solve

![Prefix Sum Pattern Cheat Sheet: Range Sum Query, Pivot Index, Subarray Sum Equals K, and Contiguous Array]({{ '/assets/images/prefix-sum-pattern.png' | relative_url }})

---

*Related reading: [Prefix State + Hash Map in C#: One Template for 5 Classic Subarray Problems]({{ '/csharp/algorithms/2026/12/11/Prefix-State-And-Hash-Map-In-CSharp.html' | relative_url }}) for full C# implementations of all 5 variations.*

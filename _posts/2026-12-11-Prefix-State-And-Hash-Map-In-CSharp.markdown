---
layout: post
title: "Prefix State + Hash Map in C#: Solving Non-Monotonic Subarray Problems in O(n)"
description: "Master the Prefix State + Hash Map pattern in C# across sums, remainders, balances, prefix XOR, and bitmask parity—with reusable templates, working implementations, and common pitfalls."
date: 2026-12-11 15:35:00 -0800
categories: [csharp, algorithms]
tags: [csharp, algorithms, data-structures, prefix-sum, hashmap, bitmask, xor, interview-prep]
---

# Prefix State + Hash Map in C#: Solving Non-Monotonic Subarray Problems in O(n)

When a problem asks for a **contiguous subarray** or **substring**, most engineers reach for sliding window first. That works great when expanding the window only moves a condition in one direction—like a sum of nonnegative numbers or a count of distinct characters.

The moment negative numbers, divisibility, equal counts, or XOR enter the picture, sliding window breaks down. Extending the right boundary might make an invalid window valid again, so you can no longer safely discard left endpoints.

That is where **Prefix State + Hash Map** takes over.

You compute a running prefix value from index `0`, compress it into a **signature** (a sum, a remainder, a balance, an XOR, or a bitmask), and store seen signatures in a hash map. Whenever two prefix indices share a matching (or target-offset) signature, the subarray between them satisfies the condition.

> **The core question:** *"What state can I track from index `0` so that two matching states cancel out?"*

---

## 1. The Pattern at a Glance

Five classic interview problem families are all the exact same algorithm with a different signature function:

| Variation | What you compute at each step | What a match in the hash map means | Classic LeetCode Problem |
| --- | --- | --- | --- |
| **Target Difference** | `prefixSum` (look up `prefixSum - k`) | The subarray between them sums to exactly `k`. | [560. Subarray Sum Equals K](https://leetcode.com/problems/subarray-sum-equals-k/) |
| **Remainder Count** | Normalized `prefixSum % k` (store *frequency*, not index) | Counts *all* subarrays whose sum is divisible by `k`. | [974. Subarray Sums Divisible by K](https://leetcode.com/problems/subarray-sums-divisible-by-k/) |
| **Balance / Offset** | Treat `0` as `-1` and `1` as `+1`, then `prefixSum` | The subarray between them has an equal number of `0`s and `1`s. | [525. Contiguous Array](https://leetcode.com/problems/contiguous-array/) |
| **Prefix XOR** | Running `prefixXor` (look up `prefixXor ^ k`) | The subarray between them has an XOR equal to `k` (or answer range queries directly). | [2588. Count the Number of Beautiful Subarrays](https://leetcode.com/problems/count-the-number-of-beautiful-subarrays/) / [1310. XOR Queries of a Subarray](https://leetcode.com/problems/xor-queries-of-a-subarray/) |
| **Bitmask Parity** | Flip a bit for each tracked character's odd/even count | Every tracked character in the subarray appears an *even* number of times. | [1371. Find the Longest Substring Containing Vowels in Even Counts](https://leetcode.com/problems/find-the-longest-substring-containing-vowels-in-even-counts/) |

---

## 2. Why They All Work the Same Way

Every version relies on an **invertible operation** (subtraction or XOR) that cancels out everything before the subarray starts:

- **Subtraction:** `P[j] - P[i]` isolates the subarray `nums[i + 1 .. j]`.
  - If you want the subarray sum to equal `k`, you need `P[j] - P[i] == k`, which rearranges to `P[i] == P[j] - k`.
  - If you want the subarray sum to be divisible by `k`, you need `(P[j] - P[i]) % k == 0`, which means `P[j]` and `P[i]` have the **same normalized remainder** modulo `k`.
- **XOR:** `P[j] ^ P[i]` cancels out everything before `i + 1` because `x ^ x == 0` and `x ^ 0 == x`.
  - If you want the subarray XOR to equal `k`, you need `P[j] ^ P[i] == k`, which rearranges to `P[i] == P[j] ^ k`.
  - Bitmask parity is just XOR over independent 1-bit counters: flipping bit `b` tracks whether symbol `b` has appeared an odd (`1`) or even (`0`) number of times. Two identical bitmasks mean every tracked symbol changed parity an even number of times between `i + 1` and `j`.

Instead of scanning backwards through every earlier `i` in `O(n)` time per `j` (giving `O(n^2)` total), you ask a `Dictionary` in `O(1)` average time: *"Have I already seen the earlier prefix state `needed`?"*

---

## 3. The Two Reusable C# Skeletons

Almost every Prefix State + Hash Map problem asks for one of two goals: **count all valid subarrays** or **find the longest valid subarray**. Only three lines change between them.

| Goal | What the map stores | Empty-prefix seed | On match | When updating the map |
| --- | --- | --- | --- | --- |
| **Count subarrays** | `signature -> frequency` | `seen[0] = 1` | `count += freq` | Always increment: `seen[sig] = seen.GetValueOrDefault(sig) + 1` |
| **Longest subarray** | `signature -> earliest index` | `firstSeen[0] = -1` | `best = Math.Max(best, i - idx)` | Record only once: `firstSeen.TryAdd(sig, i)` |

### Skeleton A: Counting Valid Subarrays

```csharp
public static int CountSubarraysSkeleton(int[] nums, int target)
{
    // Empty prefix before index 0 has state 0, seen once.
    var seen = new Dictionary<int, int> { [0] = 1 };
    int state = 0;
    int count = 0;

    for (int i = 0; i < nums.Length; i++)
    {
        state = UpdateState(state, nums[i]);
        int needed = NeededState(state, target);

        if (seen.TryGetValue(needed, out int freq))
        {
            count += freq;
        }

        seen[state] = seen.GetValueOrDefault(state) + 1;
    }

    return count;
}
```

### Skeleton B: Longest Valid Subarray

```csharp
public static int LongestSubarraySkeleton(int[] nums)
{
    // Empty prefix sits at index -1 so a match at index i has length i - (-1) = i + 1.
    var firstSeen = new Dictionary<int, int> { [0] = -1 };
    int state = 0;
    int best = 0;

    for (int i = 0; i < nums.Length; i++)
    {
        state = UpdateState(state, nums[i]);

        if (firstSeen.TryGetValue(state, out int earliestIndex))
        {
            best = Math.Max(best, i - earliestIndex);
        }
        else
        {
            firstSeen[state] = i;
        }
    }

    return best;
}
```

Notice the order inside both loops: **look up `needed` before inserting the current `state`**. If you insert first, a subarray can accidentally match itself (an empty subarray of length `0`) whenever `needed == state` (such as `k == 0`).

---

## 4. The Five Classic Variations in C#

### 4.1 Target Difference — Subarray Sum Equals K (LeetCode 560)

- **State:** running `prefixSum`
- **Lookup:** `prefixSum - k`
- **Map value:** frequency of each prefix sum

Because `nums` can contain negative numbers and zeros, the prefix sum is not monotonic, so sliding window cannot shrink safely. Storing prefix-sum frequencies solves it in `O(n)` time and `O(n)` space.

```csharp
public static int SubarraySumEqualsK(int[] nums, int k)
{
    var seen = new Dictionary<long, int> { [0] = 1 };
    long prefixSum = 0;
    int count = 0;

    foreach (int num in nums)
    {
        prefixSum += num;

        if (seen.TryGetValue(prefixSum - k, out int freq))
        {
            count += freq;
        }

        seen[prefixSum] = seen.GetValueOrDefault(prefixSum) + 1;
    }

    return count;
}
```

### 4.2 Remainder Count — Subarray Sums Divisible by K (LeetCode 974)

- **State:** normalized remainder `((prefixSum % k) + k) % k`
- **Lookup:** the same remainder `rem`
- **Map value:** frequency of each remainder

If `prefixSum[j]` and `prefixSum[i]` have the same remainder modulo `k`, then `prefixSum[j] - prefixSum[i]` is a multiple of `k`.

**C# gotcha:** In C#, `-1 % 5` evaluates to `-1`, not `4`. Without normalizing `((prefixSum % k) + k) % k`, a prefix sum of `-1` and a prefix sum of `4` would land in different buckets even though `4 - (-1) = 5` is divisible by `5`.

```csharp
public static int SubarraysDivByK(int[] nums, int k)
{
    var seen = new Dictionary<int, int> { [0] = 1 };
    long prefixSum = 0;
    int count = 0;

    foreach (int num in nums)
    {
        prefixSum += num;
        int rem = (int)(((prefixSum % k) + k) % k);

        if (seen.TryGetValue(rem, out int freq))
        {
            count += freq;
        }

        seen[rem] = seen.GetValueOrDefault(rem) + 1;
    }

    return count;
}
```

### 4.3 Balance / Offset — Contiguous Array (LeetCode 525)

- **State:** running balance where `0` adds `-1` and `1` adds `+1`
- **Lookup:** the same `balance`
- **Map value:** earliest index where that balance appeared

Whenever the same balance appears twice, the net change between those two positions is `0`, meaning the subarray between them has the exact same number of `0`s and `1`s. Because we want the **longest** subarray, we only store the first index for each balance and never overwrite it.

```csharp
public static int FindMaxLengthEqualZeroOne(int[] nums)
{
    var firstSeen = new Dictionary<int, int> { [0] = -1 };
    int balance = 0;
    int maxLength = 0;

    for (int i = 0; i < nums.Length; i++)
    {
        balance += nums[i] == 1 ? 1 : -1;

        if (firstSeen.TryGetValue(balance, out int earliestIndex))
        {
            maxLength = Math.Max(maxLength, i - earliestIndex);
        }
        else
        {
            firstSeen[balance] = i;
        }
    }

    return maxLength;
}
```

### 4.4 Prefix XOR — Count Subarrays with XOR K (and LeetCode 2588 / 1310)

- **State:** running `prefixXor`
- **Lookup:** `prefixXor ^ k`
- **Map value:** frequency of each prefix XOR

Since XOR is its own inverse (`a ^ b == k` if and only if `a ^ k == b`), counting subarrays with XOR equal to `k` is identical to `SubarraySumEqualsK` with `+` and `-` replaced by `^`. When `k == 0`, this is directly [LeetCode 2588: Count the Number of Beautiful Subarrays](https://leetcode.com/problems/count-the-number-of-beautiful-subarrays/) (where every bit must appear an even number of times).

```csharp
public static long CountSubarraysWithXorK(int[] nums, int k)
{
    var seen = new Dictionary<int, int> { [0] = 1 };
    int prefixXor = 0;
    long count = 0;

    foreach (int num in nums)
    {
        prefixXor ^= num;

        if (seen.TryGetValue(prefixXor ^ k, out int freq))
        {
            count += freq;
        }

        seen[prefixXor] = seen.GetValueOrDefault(prefixXor) + 1;
    }

    return count;
}
```

If the problem instead hands you explicit `[left, right]` queries—like [LeetCode 1310: XOR Queries of a Subarray](https://leetcode.com/problems/xor-queries-of-a-subarray/)—you do not even need the hash map. Build a `prefixXor` array of length `n + 1` once, and each query cancels the prefix in `O(1)`:

```csharp
public static int[] XorQueries(int[] arr, int[][] queries)
{
    var prefix = new int[arr.Length + 1];
    for (int i = 0; i < arr.Length; i++)
    {
        prefix[i + 1] = prefix[i] ^ arr[i];
    }

    var result = new int[queries.Length];
    for (int q = 0; q < queries.Length; q++)
    {
        int left = queries[q][0];
        int right = queries[q][1];
        result[q] = prefix[right + 1] ^ prefix[left];
    }

    return result;
}
```

### 4.5 Bitmask Parity — Longest Substring Containing Vowels in Even Counts (LeetCode 1371)

- **State:** 5-bit mask (`0..31`), one bit per vowel (`a`, `e`, `i`, `o`, `u`)
- **Lookup:** the same `mask`
- **Map value:** earliest index where that mask appeared (here an array of size `32` can replace a `Dictionary`, though a `Dictionary` follows the exact same template)

Each time you see a vowel, toggle its bit with `^=`. If the same 5-bit mask appears at `earliestIndex` and again at `i`, every vowel toggled an even number of times in `s[(earliestIndex + 1) .. i]`.

```csharp
public static int FindTheLongestSubstringEvenVowels(string s)
{
    var firstSeen = new Dictionary<int, int> { [0] = -1 };
    int mask = 0;
    int maxLength = 0;

    for (int i = 0; i < s.Length; i++)
    {
        mask ^= s[i] switch
        {
            'a' => 1 << 0,
            'e' => 1 << 1,
            'i' => 1 << 2,
            'o' => 1 << 3,
            'u' => 1 << 4,
            _ => 0
        };

        if (firstSeen.TryGetValue(mask, out int earliestIndex))
        {
            maxLength = Math.Max(maxLength, i - earliestIndex);
        }
        else
        {
            firstSeen[mask] = i;
        }
    }

    return maxLength;
}
```

---

## 5. Prefix State + Hash Map vs. Sliding Window

Both patterns solve contiguous subarray/substring problems in `O(n)` time, so knowing which one to reach for saves a lot of dead ends:

| Question | Sliding Window | Prefix State + Hash Map |
| --- | --- | --- |
| Does expanding the window move the condition monotonically? | **Yes** (nonnegative sums, distinct counts, at-most-K budgets) | **No** (negative numbers, modulo remainders, exact balance, XOR, parity) |
| Typical condition | `<= k`, `>= k`, at most `K` distinct | `== k`, divisible by `k`, equal counts, even counts |
| Extra space | `O(1)` to `O(alphabet)` | `O(n)` (or `O(k)` for remainders, `O(2^b)` for small bitmasks) |
| Pointer movement | Two pointers (`left` and `right`) | Single pass (`i`) plus hash map lookup |

For a deeper look at when two pointers can safely shrink from the left, see [Sliding Window in C#: One Template, Three Goals, and How to Recognize the Pattern]({% post_url 2026-12-11-Sliding-Window-In-CSharp-Generic-Template-And-Problem-Recognition %}).

---

## 6. Five Common Pitfalls in C#

1. **Forgetting the empty-prefix seed (`0 -> 1` or `0 -> -1`).** Without seeding the map before index `0`, any valid subarray that starts at index `0` will be missed.
2. **Overwriting the earliest index on longest-subarray problems.** Always check `TryGetValue` first (or use `TryAdd`) so the map keeps the smallest index for each signature.
3. **Negative remainders with `%` in C#.** Always normalize with `((prefixSum % k) + k) % k` whenever `prefixSum` can be negative.
4. **Updating the map before looking up `needed`.** When `k == 0` (or when matching identical states like remainders, balances, or bitmasks), inserting before querying will count the empty subarray `[i + 1 .. i]` or miscalculate lengths.
5. **32-bit overflow in running sums or counts.** Use `long` for `prefixSum` when array values can reach `10^9`, and `long` for `count` when an array of length `10^5` can have `O(n^2)` valid subarrays (like LeetCode 2588).

---

## 7. Quick Recognition Checklist

Whenever you see a problem asking for a **contiguous subarray or substring** with a **non-monotonic** condition, run through three questions:

1. **What operation cancels out the prefix?** Subtraction (sums, balances, remainders) or XOR (bit-level XOR, character parity)?
2. **What is the minimal signature two indices must share?** Exact value, `value - k`, normalized remainder `% k`, `value ^ k`, or a bitmask?
3. **Am I counting or maximizing length?** Counting stores frequencies with seed `0 -> 1`; longest length stores earliest index with seed `0 -> -1`.

### Related Posts

- [Sliding Window in C#: One Template, Three Goals, and How to Recognize the Pattern]({% post_url 2026-12-11-Sliding-Window-In-CSharp-Generic-Template-And-Problem-Recognition %})
- [Keyword to Algorithm: A Coding Interview Cheat Sheet]({% post_url 2026-12-11-Keyword-To-Algorithm-Coding-Interview-Cheat-Sheet %})

---
layout: post
title: "Sliding Window in C#: One Template, Three Goals, and How to Recognize the Pattern"
description: "Learn when sliding window fits, adapt an expand-shrink-update C# template for longest, shortest, and counting problems, and recognize when prefix sums or a monotonic deque are better."
date: 2026-12-11 14:40:00 -0800
categories: [csharp, algorithms]
tags: [csharp, algorithms, data-structures, sliding-window, two-pointers, prefix-sum, hashmap, interview-prep]
---

# Sliding Window in C#: One Template, Three Goals, and How to Recognize the Pattern

Sliding window replaces repeated work over overlapping **contiguous intervals** with a running state. Instead of rebuilding the sum or character counts for every subarray, add the new rightmost item and remove items that leave from the left.

The mechanics are simple:

**Expand right -> update the state -> shrink left when appropriate -> record the answer.**

The difficult part is deciding **whether moving `left` only forward can be correct**, and **where to record the answer**. Those two decisions distinguish a reusable pattern from a loop that happens to pass a few examples.

This guide starts with a generic C# frequency-map template, then adapts it to longest windows, shortest windows, counting, and fixed-size windows.

> **The key question:** Can you maintain a useful boundary between qualifying and nonqualifying windows without moving either pointer backward?

---

## 1. How to Recognize a Sliding-Window Problem

Look for these signals together, not just the word "substring."

| Signal | Why it matters | Typical examples |
| --- | --- | --- |
| The answer is a **contiguous** subarray or substring | One pair of endpoints describes it | Longest substring, shortest subarray, fixed-length segment |
| Neighboring candidates overlap heavily | Most state can be reused | Sum, frequencies, number of zeros |
| Adding and removing an endpoint is cheap | You avoid rescanning the entire interval | Increment/decrement a count, add/subtract a value |
| A fixed size or a monotonic validity rule controls the left boundary | Earlier starts can be discarded safely | At most K distinct, no repeated characters, nonnegative sum thresholds |
| The goal is a length, count, or rolling aggregate | Maintaining the interval directly is useful | Longest valid window, number of qualifying subarrays |

### A 10-Second Decision Table

| Problem shape | Best starting point |
| --- | --- |
| Exactly K consecutive items | Fixed-size window |
| Longest interval with **at most** some resource | Expand; shrink while invalid; update afterward |
| Shortest interval with **at least** some resource | Expand; update and shrink while valid |
| Count intervals with a downward-closed validity rule | Restore validity; add `right - left + 1` |
| Exactly K distinct values | `AtMost(K) - AtMost(K - 1)` |
| Sum equals a target with arbitrary negative values | Prefix sum plus hash map |
| Maximum/minimum value inside every size-K window | Sliding window plus monotonic deque |
| A subsequence, not a contiguous interval | Usually another technique |

**"At most" and "at least" are clues, not proofs.** You still need to verify how the constraint behaves when an endpoint moves.

---

## 2. The Mental Model: What Is in the Window?

At any moment, the current window is the inclusive interval **`[left, right]`**. Its length is:

`right - left + 1`

The state must describe **exactly those items**: no missing incoming item, no outgoing item left behind.

| Constraint or aggregate | State to maintain |
| --- | --- |
| Sum of values | `long sum` |
| At most K distinct values | Frequency dictionary; `Count` is the distinct count |
| No repeated characters | Frequencies plus a local duplicate check, or last-seen indices |
| At most K zeros | Integer zero counter |
| Cover every required character, including duplicates | Required/current frequencies plus a satisfied-requirement counter |
| Maximum or minimum value | Monotonic deque of candidate indices |

A frequency dictionary is not mandatory. **Use the smallest state that supports correct additions, removals, and checks.**

---

## 3. Your Generic Variable-Window Template

Here is the expand-shrink-update structure as a complete **longest-window** helper. The validity rule is a parameter instead of an undefined `IsWindowValid` method.

```csharp
public static int SlidingWindowVariable(
    int[] nums,
    Func<IReadOnlyDictionary<int, int>, bool> isWindowValid)
{
    ArgumentNullException.ThrowIfNull(nums);
    ArgumentNullException.ThrowIfNull(isWindowValid);

    int left = 0;
    int result = 0;
    var windowState = new Dictionary<int, int>();

    if (!isWindowValid(windowState))
        throw new ArgumentException(
            "The longest-window predicate must accept an empty window.",
            nameof(isWindowValid));

    for (int right = 0; right < nums.Length; right++)
    {
        int incoming = nums[right];
        windowState[incoming] = windowState.GetValueOrDefault(incoming) + 1;

        while (!isWindowValid(windowState))
        {
            int outgoing = nums[left];
            windowState[outgoing]--;
            if (windowState[outgoing] == 0)
                windowState.Remove(outgoing);

            left++;
        }

        result = Math.Max(result, right - left + 1);
    }

    return result;
}
```

For **at most two distinct values**, call `SlidingWindowVariable(nums, state => state.Count <= 2)`. For at most K, replace `2` with a nonnegative K.

### The Contract Behind the Helper

- The predicate is read-only and depends on the current frequencies and fixed problem parameters.
- An empty window is valid.
- Removing items from a valid window keeps it valid.
- Consequently, extending an invalid window cannot make it valid again: discarded starts cannot become useful later.
- For expected `O(n)` time, each state update and validity check must take expected `O(1)` time.

These are appropriate assumptions for **at most K distinct values**. They are not true for every conceivable predicate. For example, **exactly K distinct values** does not accept an empty window when K is positive and is not preserved by arbitrary shrinking.

The initial check catches a bad empty-window rule; it does **not** prove the other mathematical assumptions.

> **Do not hide a linear scan inside the predicate.** Calling `Values.All(...)` or recomputing the sum on every check can destroy the linear-time guarantee. Maintain the necessary counter or aggregate incrementally instead.

The examples target .NET 6 or later and use `System` and `System.Collections.Generic`. Each method can be placed inside a class.

---

## 4. The Three Goals: Longest, Shortest, and Counting

The same pointer movements support different objectives, but the **loop condition and update position must match the goal**.

| Goal | Inner loop | When to update | Initial result | If nothing qualifies |
| --- | --- | --- | --- | --- |
| Longest valid interval | While **invalid** | After validity is restored | `0` | Return `0` |
| Shortest satisfying interval | While **valid** | Before removing the left item | `int.MaxValue` | Convert the sentinel to the problem's required result |
| Count all valid intervals | While **invalid** | Add the number of valid starts afterward | `0L` | Return `0` |

Changing only `Math.Max` to `Math.Min` is **not** enough to turn a longest-window solution into a shortest-window solution.

---

## 5. Longest Window: Shrink While Invalid

### Example A: Longest Substring Without Repeating Characters

**Recognition:** The answer is contiguous. A duplicate makes a window invalid. Removing characters can repair it.

Before adding the next character, the previous window contains no duplicates. Therefore, after adding `incoming`, **only its frequency can violate the rule**. You do not need to scan every dictionary entry.

```csharp
public static int LongestUniqueSubstring(string text)
{
    ArgumentNullException.ThrowIfNull(text);

    int left = 0;
    int result = 0;
    var windowState = new Dictionary<char, int>();

    for (int right = 0; right < text.Length; right++)
    {
        char incoming = text[right];
        windowState[incoming] = windowState.GetValueOrDefault(incoming) + 1;

        while (windowState[incoming] > 1)
        {
            char outgoing = text[left];
            windowState[outgoing]--;
            if (windowState[outgoing] == 0)
                windowState.Remove(outgoing);

            left++;
        }

        result = Math.Max(result, right - left + 1);
    }

    return result;
}
```

For `"abba"`:

| `right` | Incoming | What happens | Valid window afterward | Best length |
| --- | --- | --- | --- | --- |
| 0 | `a` | Add it | `"a"` | 1 |
| 1 | `b` | Add it | `"ab"` | 2 |
| 2 | `b` | Remove `a`, then the older `b` | `"b"` | 2 |
| 3 | `a` | Add it | `"ba"` | 2 |

Notice why the inner loop is **`while`**, not `if`: removing only `a` would leave `"bb"` invalid.

**Complexity:** Expected `O(n)` time and `O(d)` space, where d is the maximum number of distinct characters stored. This implementation measures C# UTF-16 `char` values; Unicode code points or user-perceived characters require a different iteration/indexing model.

### Example B: Longest Run of Ones After Flipping at Most K Zeros

**Recognition:** Instead of actually flipping values, treat every zero as consuming one unit of a budget. A valid window has at most K zeros.

The input is assumed to contain only `0` and `1`.

```csharp
public static int LongestOnesAfterKFlips(int[] nums, int k)
{
    ArgumentNullException.ThrowIfNull(nums);
    if (k < 0)
        throw new ArgumentOutOfRangeException(nameof(k));

    int left = 0;
    int result = 0;
    int zeros = 0;

    for (int right = 0; right < nums.Length; right++)
    {
        if (nums[right] == 0)
            zeros++;

        while (zeros > k)
        {
            if (nums[left] == 0)
                zeros--;
            left++;
        }

        result = Math.Max(result, right - left + 1);
    }

    return result;
}
```

For `[1, 1, 0, 0, 1, 1, 1]` and `k = 1`, the answer is `4`, using `[0, 1, 1, 1]`.

**Complexity:** `O(n)` time and `O(1)` space.

---

## 6. Shortest Window: Update and Shrink While Valid

### Example: Minimum-Length Subarray with Sum at Least a Target

**Recognition:** Values are **nonnegative**, and the target is **positive**. Extending the window cannot reduce its sum. Once the target is reached, remove from the left to find the shortest satisfying interval ending at this `right`.

```csharp
public static int MinSubArrayLen(int[] nums, int target)
{
    ArgumentNullException.ThrowIfNull(nums);
    if (target <= 0)
        throw new ArgumentOutOfRangeException(nameof(target));

    int left = 0;
    int result = int.MaxValue;
    long sum = 0;

    for (int right = 0; right < nums.Length; right++)
    {
        sum += nums[right];

        while (sum >= target)
        {
            result = Math.Min(result, right - left + 1);
            sum -= nums[left];
            left++;
        }
    }

    return result == int.MaxValue ? 0 : result;
}
```

For `[2, 3, 1, 2, 4, 3]` and target `7`, the answer is `2`, from `[4, 3]`.

**Why record before shrinking?** The current window satisfies the requirement. Removing the next item may make it invalid, so save its length first.

**Why can an old start be discarded?** You already recorded a satisfying interval with that start. Any later right endpoint would make that same-start interval longer, not a better shortest answer.

**Complexity:** `O(n)` time and `O(1)` space. The `long` accumulator avoids overflowing an `int` sum. The method assumes nonnegative elements; it does not validate them individually.

The same **shrink-while-valid** structure also fits **Minimum Window Substring**, but the state is required/current character frequencies plus a coverage counter, not a sum.

---

## 7. Counting: Why Add `right - left + 1`?

### Example: Count Subarrays with at Most K Distinct Values

After shrinking, suppose `[left, right]` has at most K distinct values. Every suffix ending at `right` is also valid:

`[left, right]`, `[left + 1, right]`, ..., `[right, right]`

There are **`right - left + 1`** such nonempty subarrays. Earlier starts are invalid, so this counts exactly the valid subarrays ending at `right`.

```csharp
public static long CountAtMostKDistinct(int[] nums, int k)
{
    ArgumentNullException.ThrowIfNull(nums);
    if (k < 0)
        throw new ArgumentOutOfRangeException(nameof(k));

    int left = 0;
    long result = 0;
    var windowState = new Dictionary<int, int>();

    for (int right = 0; right < nums.Length; right++)
    {
        int incoming = nums[right];
        windowState[incoming] = windowState.GetValueOrDefault(incoming) + 1;

        while (windowState.Count > k)
        {
            int outgoing = nums[left];
            windowState[outgoing]--;
            if (windowState[outgoing] == 0)
                windowState.Remove(outgoing);

            left++;
        }

        result += right - left + 1;
    }

    return result;
}
```

For `[1, 2, 1]` and `k = 2`, the contributions by right endpoint are `1 + 2 + 3 = 6`.

For `k = 0`, each expanded window shrinks to empty and contributes `0`; the empty subarray itself is not counted.

**Use `long`:** An array of length `100,000` can have `5,000,050,000` qualifying subarrays, which exceeds `int.MaxValue`.

### Exactly K: Subtract Two "At Most" Counts

Every subarray with exactly K distinct values appears in `AtMost(K)` but not in `AtMost(K - 1)`:

`Exactly(K) = AtMost(K) - AtMost(K - 1)`

```csharp
public static long CountExactlyKDistinct(int[] nums, int k)
{
    ArgumentNullException.ThrowIfNull(nums);
    if (k < 0)
        throw new ArgumentOutOfRangeException(nameof(k));

    if (k == 0)
        return 0;

    return CountAtMostKDistinct(nums, k) - CountAtMostKDistinct(nums, k - 1);
}
```

For `[1, 2, 1]`, exactly two distinct values gives `6 - 3 = 3`.

Both counts take expected `O(n)` time, so two passes are still expected `O(n)`. The frequency dictionary uses `O(min(n, K + 1))` space, including the temporarily invalid expanded window.

**Do not use the counting formula blindly.** It requires every suffix of a valid window to be valid. "Exactly K distinct" does not have that property directly.

---

## 8. Fixed-Size Windows: Let the Length Control Shrinking

### Example: Maximum Sum of Exactly K Consecutive Values

There is no variable validity predicate. Add the incoming item, remove the outgoing item when the window becomes too large, then evaluate only complete size-K windows.

```csharp
public static long MaxFixedWindowSum(int[] nums, int k)
{
    ArgumentNullException.ThrowIfNull(nums);
    if (k <= 0 || k > nums.Length)
        throw new ArgumentOutOfRangeException(nameof(k));

    int left = 0;
    long sum = 0;
    long result = long.MinValue;

    for (int right = 0; right < nums.Length; right++)
    {
        sum += nums[right];

        while (right - left + 1 > k)
        {
            sum -= nums[left];
            left++;
        }

        if (right - left + 1 == k)
            result = Math.Max(result, sum);
    }

    return result;
}
```

For `[-4, -2, -7, -1]` and `k = 2`, the answer is `-6`. Initializing the result to `0` would incorrectly report a nonexistent zero-sum window.

**Negative numbers are fine here.** The boundary is determined by length, not by whether adding/removing values increases or decreases the sum.

**Complexity:** `O(n)` time and `O(1)` extra space for an in-memory array.

---

## 9. Why the Nested Loops Are Still Linear

The inner loop does not restart `left` from zero for each `right`.

- `right` advances at most n times.
- `left` advances at most n times.
- Each item enters the maintained window once and leaves at most once.

That is at most linear many additions and removals, not `n * n`.

For dictionary-based versions, the expected `O(n)` bound assumes expected constant-time dictionary operations. It also assumes your validity check does not scan the window or dictionary.

**Array space versus streaming space:** The scalar examples use constant auxiliary space because they can reread `nums[left]`. A stream without access to past items may require a queue or ring buffer to remember outgoing values.

---

## 10. When Sliding Window Is the Wrong Tool

### Negative Values Can Break Sum-Based Boundary Decisions

Consider finding the shortest subarray with sum at least `3` in:

`[1, -1, 3]`

The total sum first reaches `3` at the final element. A naive positive-number window records length `3`, removes the first `1`, and stops because the remaining sum is `2`.

But removing the next value, `-1`, would **increase** the sum back to `3`, exposing the correct one-element answer `[3]`. The naive loop stops too early because the sum is no longer monotonic under shrinking.

Use the right alternative:

| Task | Better starting point |
| --- | --- |
| Count subarrays whose sum equals a target, with arbitrary signs | Prefix sums plus a frequency hash map |
| Shortest subarray with sum at least K, with arbitrary signs | Prefix sums plus a monotonic deque |
| Maximum sum over all nonempty subarrays, without extra constraints | Kadane's algorithm |
| Many sum queries over a static array | Prefix sums |
| Range aggregates with frequent point updates | Fenwick tree or segment tree, depending on the operation |

**Do not generalize this to "negative values mean no sliding window."** Distinct-value constraints work with negative keys, and fixed-size sum windows work with any signs.

### Not Every Window Aggregate Supports Simple Removal

If the current maximum leaves a window, one integer cannot tell you the next maximum. Use a **monotonic deque** for sliding-window maximum/minimum; do not rescan all K items after every move.

For **anagrams or permutation matching**, use a fixed-size frequency window, ideally with a mismatch/coverage counter or a bounded-alphabet comparison. The substring keyword alone does not choose the state.

### Subsequences Are Not Windows

Sliding window keeps everything between its endpoints. A subsequence can skip interior items, so problems such as Longest Increasing Subsequence need a different approach.

---

## 11. The Best-Fit Problem Families

| Family | What makes it fit? | Practice |
| --- | --- | --- |
| No repeated characters | A duplicate is repaired by removing from the left | [Longest Substring Without Repeating Characters](https://leetcode.com/problems/longest-substring-without-repeating-characters/) |
| At most K distinct values | Deleting items cannot increase the distinct count | [Fruit Into Baskets](https://leetcode.com/problems/fruit-into-baskets/) |
| At most K violations or flips | Track a budget consumed by items inside the window | [Max Consecutive Ones III](https://leetcode.com/problems/max-consecutive-ones-iii/) |
| Minimum nonnegative sum threshold | Expansion cannot decrease the sum | [Minimum Size Subarray Sum](https://leetcode.com/problems/minimum-size-subarray-sum/) |
| Minimum required-character coverage | Expand until covered, then shrink while coverage survives | [Minimum Window Substring](https://leetcode.com/problems/minimum-window-substring/) |
| Exactly K distinct values | Difference of two downward-closed "at most" counts | [Subarrays with K Different Integers](https://leetcode.com/problems/subarrays-with-k-different-integers/) |
| Fixed-size averages or sums | Length alone determines which value leaves | [Maximum Average Subarray I](https://leetcode.com/problems/maximum-average-subarray-i/) |
| Fixed-size multiset matching | Compare maintained counts against required counts | [Find All Anagrams in a String](https://leetcode.com/problems/find-all-anagrams-in-a-string/) |
| Maximum within each fixed-size interval | A deque removes dominated and expired candidates | [Sliding Window Maximum](https://leetcode.com/problems/sliding-window-maximum/) |

**Suggested order:** Fixed-size sum -> no repeats -> at most K distinct -> at most K flips -> shortest sum -> exactly K counting -> minimum coverage -> monotonic deque.

---

## 12. The Interview Checklist

1. **Is the answer contiguous?** If not, do not force a window.
2. **Is the size fixed or variable?** Fixed size does not need a monotonic sum constraint.
3. **What is the exact state?** A sum, count, frequency map, coverage counter, or deque?
4. **What happens when an endpoint moves?** Prove why discarded starts cannot become useful again.
5. **What is the goal?** Longest: shrink while invalid. Shortest: record and shrink while valid. Counting: verify every suffix qualifies before adding the window length.
6. **Are the edge cases explicit?** Empty input, no answer, K equal to zero, negative values, all-negative fixed windows, and result overflow.

The reusable part is **expand, maintain, shrink, record**. The correctness comes from proving the window rule and putting the answer update in the right place.

### Related Guides

- [Two pointers: the four patterns and how they differ from sliding window]({% post_url 2026-12-09-Mastering-Two-Pointers-In-CSharp-Patterns-Templates-And-Variations %})
- [Prefix sums: when algebra is a better fit than moving a window]({% post_url 2026-12-08-Mastering-Prefix-Sum-In-CSharp-Patterns-And-Combinations %})
- [Keyword to Algorithm: recognize the signal, then check the invariant]({% post_url 2026-12-11-Keyword-To-Algorithm-Coding-Interview-Cheat-Sheet %})

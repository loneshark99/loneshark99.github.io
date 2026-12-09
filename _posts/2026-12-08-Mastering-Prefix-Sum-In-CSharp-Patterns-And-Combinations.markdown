---
layout: post
title: "Mastering Prefix Sum in C#: How It Works, When to Spot It, and Power Combinations"
description: "A complete C# LeetCode playbook for Prefix Sum—core mechanics, how to recognize prefix-sum problems vs. sliding window, 7 power pairings (HashMap, Modulo, Suffix, Binary Search, Difference Array, 2D Matrix, Tree DFS & Monotonic Deque), common pitfalls, and a 10-second cheat sheet."
date: 2026-12-08 19:15:00 -0800
categories: [csharp, algorithms]
tags: [csharp, algorithms, data-structures, prefix-sum, sliding-window, hashmap, leetcode, interview-prep]
---

# Mastering Prefix Sum in C#: How It Works, When to Spot It, and Power Combinations

Most developers first meet **Prefix Sum** as a tiny trick for answering *"What is the sum of elements from index `L` to `R`?"* in `O(1)` time. Because the idea looks so simple, it is easy to underestimate.

Then you hit a LeetCode Medium or Hard—*Subarray Sum Equals K*, *Contiguous Array*, *Subarray Sums Divisible by K*, *Path Sum III*, or *Corporate Flight Bookings*—and suddenly a brute-force `O(n²)` loop times out while Sliding Window fails because of negative numbers.

The real breakthrough happens when you stop thinking of Prefix Sum as *"precomputing sums"* and start thinking of it as **algebraic range decomposition**:

> Any contiguous range `[L..R]` is just the **difference of two prefixes**:
> `sum(L..R) = prefix[R + 1] - prefix[L]`

Once you rewrite a subarray condition as an equation between two prefixes, you can pair Prefix Sum with **HashMaps, Modulo arithmetic, Binary Search, Difference Arrays, 2D matrices, Tree DFS, and Monotonic Deques** to collapse `O(n²)` problems down to `O(n)` or `O(n log n)`.

---

## The Core Mental Model: Turning Any Range Into Two Prefixes

Suppose we have `nums = [3, 1, -2, 5, 2]`. Instead of summing `[L..R]` from scratch on every query, we precompute a `prefix` array of length **`n + 1`** where `prefix[i]` stores the sum of the first `i` elements (`nums[0 .. i-1]`):

```text
Index:     0    1    2    3    4    5
nums:    [ 3,   1,  -2,   5,   2 ]
prefix:  [ 0,   3,   4,   2,   7,   9 ]
           ^
     sentinel 0 (empty prefix)

Range sum [1..3] = nums[1] + nums[2] + nums[3] = 1 + (-2) + 5 = 4
Formula:           prefix[3 + 1] - prefix[1]   = 7 - 3        = 4
```

Always allocate `prefix` with length **`n + 1`** and `prefix[0] = 0`. That leading zero sentinel eliminates `if (L == 0)` boundary checks forever.

### The Algebraic Rewrite That Unlocks LeetCode

For range-query problems, you compute `prefix[R + 1] - prefix[L]` directly.
For **subarray-search problems** (*"find a subarray whose sum equals `k`"*), you rearrange the exact same equation:

```text
prefix[j] - prefix[i] == k      (for some earlier index i < j)
           │
           ▼  rearrange for the unknown past prefix
prefix[i] == prefix[j] - k
```

At every step `j`, you already know `currentPrefix = prefix[j]` and `k`. So instead of looping backward over every earlier `i` (`O(n²)`), you simply ask a `Dictionary`: **"Have I seen `currentPrefix - k` before?"** in `O(1)`.

```mermaid
flowchart LR
    A["Current index j<br/>runningSum = prefix[j]"] --> B["Compute target past prefix<br/>needed = runningSum - k"]
    B --> C{"Dictionary contains<br/>needed?"}
    C -->|Yes| D["Found valid subarray(s) [i..j-1]!<br/>Add count or update max length"]
    C -->|No| E["No subarray ending at j"]
    D --> F["Record runningSum in Dictionary<br/>(AFTER querying!)"]
    E --> F

    classDef step fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef hit fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef note fill:#fef3c7,stroke:#d97706,color:#78350f
    class A,B,C step
    class D hit
    class F note
```

---

## Standard C# Templates

### 1. Static 1D Prefix Sum Template (`n + 1` Convention)

Use this when the array does not change and you need fast repeated range queries:

```csharp
public class RangeSumQuery
{
    private readonly long[] _prefix;

    public RangeSumQuery(int[] nums)
    {
        _prefix = new long[nums.Length + 1];
        for (int i = 0; i < nums.Length; i++)
        {
            _prefix[i + 1] = _prefix[i] + nums[i];
        }
    }

    // Inclusive sum of nums[left..right] in O(1)
    public long SumRange(int left, int right) => _prefix[right + 1] - _prefix[left];
}
```

### 2. Running Prefix Sum + `Dictionary` Template (The #1 LeetCode Pattern)

When you only scan left-to-right once, you don't even need the `prefix[]` array—just a single `long runningSum` variable and a `Dictionary`:

```csharp
// Variant A: COUNT subarrays with sum == k
public int CountSubarraysWithSum(int[] nums, int k)
{
    var prefixCounts = new Dictionary<long, int> { [0] = 1 }; // Empty prefix seen once
    long runningSum = 0;
    int total = 0;

    foreach (int num in nums)
    {
        runningSum += num;

        // 1. Query BEFORE inserting current runningSum
        if (prefixCounts.TryGetValue(runningSum - k, out int count))
            total += count;

        // 2. Record current runningSum
        prefixCounts[runningSum] = prefixCounts.GetValueOrDefault(runningSum) + 1;
    }

    return total;
}
```

> **The Two Dictionary Seeds You Must Memorize:**
> - **Counting subarrays** (*"how many?"*) → store **frequency**, seeded with `{ [0] = 1 }`.
> - **Longest subarray** (*"max length?"*) → store **earliest index**, seeded with `{ [0] = -1 }` (and only insert if `!map.ContainsKey(runningSum)` so you keep the leftmost index!).

---

## How to Identify a Prefix Sum Problem in Interviews

When you read a LeetCode prompt, look for these **four signals**:

1. **Contiguous subarray or range keywords:** *"subarray"*, *"contiguous"*, *"range sum"*, *"between index `L` and `R`"*, *"excluding index `i`"*, *"pivot index"*, or *"balance of 0s and 1s"*. *(Note: "sub**sequence**" is usually DP/Greedy, not Prefix Sum.)*
2. **Negative numbers or zeros break Sliding Window:**
   Sliding Window requires **monotonicity**—expanding the right pointer must consistently move you closer to (or past) the condition, and shrinking the left pointer must reverse it. The moment negative numbers enter the array, shrinking can *increase* the sum. That is your biggest green light to switch to **Prefix Sum + HashMap**.
3. **An invertible operation:**
   Prefix Sum works for any associative operation with an inverse:
   - Addition (`+` / `-`)
   - Bitwise XOR (`^` / `^`, since `a ^ a == 0`!)
   - Character/state frequency vectors (26-element count arrays or bitmasks for odd/even parity)
4. **Static array + many queries (or many range updates + one read):**
   Multiple `sum(L..R)` queries scream **Prefix Sum**; multiple `add(L..R, val)` updates scream **Difference Array** (the inverse of Prefix Sum).

```mermaid
flowchart TD
    Q1{"Contiguous subarray or<br/>range query/update problem?"}
    Q2{"Many range UPDATES<br/>+ final array read?"}
    Q3{"Are all numbers<br/>non-negative (>= 0)?"}
    Q4{"Exact equality (= k, % k == 0)<br/>or inequality (>= k)?"}
    Q5{"Need O(1) static queries<br/>or dynamic window?"}

    DIFF["Difference Array<br/>+ 1 final Prefix Sum pass"]
    SW["Sliding Window (Two Pointers)<br/>or Prefix Sum + Binary Search"]
    PSH["Prefix Sum + HashMap<br/>(or Modulo / XOR / Bitmask)"]
    DEQ["Prefix Sum + Monotonic Deque<br/>(e.g., Shortest Subarray >= K)"]
    STAT["Static 1D / 2D Prefix Sum<br/>O(1) per query"]

    Q1 -->|Yes| Q2
    Q2 -->|Yes| DIFF
    Q2 -->|No| Q3
    Q3 -->|Yes| Q5
    Q5 -->|"Static queries"| STAT
    Q5 -->|"Single pass / window"| SW
    Q3 -->|"No (negatives exist!)"| Q4
    Q4 -->|"Exact equality / divisibility"| PSH
    Q4 -->|"Inequality (sum >= k)"| DEQ

    classDef choice fill:#f3f4f6,stroke:#4b5563,color:#111827
    classDef ps fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef other fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef adv fill:#fef3c7,stroke:#d97706,color:#78350f
    class Q1,Q2,Q3,Q4,Q5 choice
    class PSH,STAT,DIFF ps
    class SW other
    class DEQ adv
```

### Quick Comparison: Prefix Sum vs. Neighbors

| Technique | Handles Negatives? | Supports Point Updates? | Build / Query Time | Best Fit |
| :--- | :--- | :--- | :--- | :--- |
| **Prefix Sum** | **Yes** | No (`O(n)` rebuild) | `O(n)` / `O(1)` | Static range sums, subarray sum with negatives |
| **Sliding Window** | **No** (needs monotonicity) | N/A (single pass) | `O(n)` total | Positive-only subarray sum/length, substring windows |
| **Difference Array** | **Yes** | Range add in `O(1)` | `O(1)` update / `O(n)` build | Batch range increments before final read |
| **Fenwick / Segment Tree** | **Yes** | **Yes (`O(log n)`)** | `O(n)` / `O(log n)` | Interleaved point updates AND range sum queries |

---

## Deep Dive: 7 Power Pairings (Prefix Sum + Other Techniques in C#)

Most Medium and Hard Prefix Sum problems are really **Prefix Sum + one companion technique**. Here are the seven pairings that cover ~95% of interview questions.

### 1. Prefix Sum + HashMap (State Transformation) — *Contiguous Array (LC 525)*

**Problem:** Find the longest contiguous subarray with an equal number of `0`s and `1`s.
**Trick:** Transform `0 -> -1` and keep `1 -> +1`. Now *"equal 0s and 1s"* becomes *"longest subarray with sum `0`"*—i.e., find the **first** index where the same `runningSum` appeared!

```csharp
public int FindMaxLength(int[] nums)
{
    // Value = earliest index where this runningSum occurred
    var firstIndex = new Dictionary<int, int> { [0] = -1 };
    int runningSum = 0;
    int maxLen = 0;

    for (int i = 0; i < nums.Length; i++)
    {
        runningSum += nums[i] == 1 ? 1 : -1;

        if (firstIndex.TryGetValue(runningSum, out int prevIdx))
        {
            maxLen = Math.Max(maxLen, i - prevIdx);
        }
        else
        {
            firstIndex[runningSum] = i; // Keep ONLY the earliest index
        }
    }

    return maxLen;
}
```

*Time:* `O(n)` | *Space:* `O(n)`.

---

### 2. Prefix Sum + Modulo Arithmetic — *Subarray Sums Divisible by K (LC 974)*

**Problem:** Count contiguous subarrays whose sum is divisible by `k`.
**Math Insight:** `(prefix[j] - prefix[i]) % k == 0` if and only if `prefix[j] % k == prefix[i] % k`. Two prefixes with the **same remainder** bracket a subarray divisible by `k`!

```csharp
public int SubarraysDivByK(int[] nums, int k)
{
    var remCounts = new Dictionary<int, int> { [0] = 1 };
    int runningSum = 0;
    int total = 0;

    foreach (int num in nums)
    {
        runningSum += num;

        // CRITICAL in C#: normalize negative remainders into [0, k - 1]
        int rem = ((runningSum % k) + k) % k;

        if (remCounts.TryGetValue(rem, out int count))
            total += count;

        remCounts[rem] = remCounts.GetValueOrDefault(rem) + 1;
    }

    return total;
}
```

> **C# Pitfall:** In C#, `-1 % 5` evaluates to **`-1`**, not `4`. Always normalize negative remainders with `((sum % k) + k) % k` so `-1` and `4` map to the same bucket.

---

### 3. Prefix + Suffix (Bidirectional Passes) — *Product of Array Except Self (LC 238)*

**Problem:** Return an array where `ans[i]` is the product of all elements except `nums[i]`, without using division.
**Trick:** Because multiplication by `0` is not invertible, split the answer at index `i` into `prefixProduct[0..i-1] * suffixProduct[i+1..n-1]`:

```csharp
public int[] ProductExceptSelf(int[] nums)
{
    int n = nums.Length;
    int[] result = new int[n];

    // Pass 1 (left -> right): store prefix product before index i
    int prefix = 1;
    for (int i = 0; i < n; i++)
    {
        result[i] = prefix;
        prefix *= nums[i];
    }

    // Pass 2 (right -> left): multiply by suffix product after index i
    int suffix = 1;
    for (int i = n - 1; i >= 0; i--)
    {
        result[i] *= suffix;
        suffix *= nums[i];
    }

    return result;
}
```

*Time:* `O(n)` | *Extra Space:* `O(1)` (excluding the output array). This exact prefix + suffix pattern also solves *Trapping Rain Water* (`prefixMax` + `suffixMax`) and *Find Pivot Index*.

---

### 4. Prefix Sum + Binary Search — *Random Pick with Weight (LC 528)*

**Key Property:** Whenever every element in `nums` is **positive** (or non-negative), the `prefix` array is **strictly increasing** (sorted!). That unlocks `O(log n)` binary search on cumulative sums.

```csharp
public class WeightedPicker
{
    private readonly int[] _prefix;
    private readonly int _total;

    public WeightedPicker(int[] weights)
    {
        _prefix = new int[weights.Length];
        int sum = 0;
        for (int i = 0; i < weights.Length; i++)
        {
            sum += weights[i];
            _prefix[i] = sum;
        }
        _total = sum;
    }

    public int PickIndex()
    {
        // Random integer in [1, _total]
        int target = Random.Shared.Next(1, _total + 1);

        // Lower-bound binary search: first index where _prefix[mid] >= target
        int left = 0, right = _prefix.Length - 1;
        while (left < right)
        {
            int mid = left + (right - left) / 2;
            if (_prefix[mid] < target)
                left = mid + 1;
            else
                right = mid;
        }
        return left;
    }
}
```

*Build:* `O(n)` | *Query:* `O(log n)`.

---

### 5. Difference Array (The Inverse of Prefix Sum) — *Corporate Flight Bookings (LC 1109)*

**Problem:** You receive `m` bookings `[first, last, seats]` (1-indexed) and must return the total seats booked on each of `n` flights.
**Trick:** Updating every flight in `[first..last]` takes `O(n * m)`. Instead, record only the **slope changes** in a `diff` array in `O(1)` per booking, then run **one Prefix Sum pass** at the end:

```csharp
public int[] CorpFlightBookings(int[][] bookings, int n)
{
    int[] diff = new int[n + 1];

    // O(1) per range update: +seats starts at L, -seats cancels right after R
    foreach (var b in bookings)
    {
        int left = b[0] - 1;  // convert 1-indexed -> 0-indexed
        int right = b[1] - 1;
        int seats = b[2];

        diff[left] += seats;
        if (right + 1 < n)
            diff[right + 1] -= seats;
    }

    // Reconstruct final array via single Prefix Sum pass
    int[] result = new int[n];
    int running = 0;
    for (int i = 0; i < n; i++)
    {
        running += diff[i];
        result[i] = running;
    }

    return result;
}
```

*Time:* `O(m + n)` instead of `O(m * n)`. Same pattern powers *Car Pooling (LC 1094)* and *Range Addition (LC 370)*.

---

### 6. 2D Prefix Sum (Inclusion–Exclusion) — *Range Sum Query 2D (LC 304)*

Extend the `n + 1` sentinel idea to a `(rows + 1) × (cols + 1)` matrix where `pre[r + 1, c + 1]` stores the sum of the rectangle from `(0, 0)` to `(r, c)`:

```text
+-----------+---------+
| Top-Left  |   Top   |    Sum(r1..r2, c1..c2) =
| (added 2x)| (sub)   |        pre[r2+1, c2+1]
+-----------+---------+      - pre[r1,   c2+1]   (remove Top)
|   Left    | TARGET  |      - pre[r2+1, c1  ]   (remove Left)
|  (sub)    |         |      + pre[r1,   c1  ]   (add back Top-Left)
+-----------+---------+
```

```csharp
public class NumMatrix
{
    private readonly int[,] _pre;

    public NumMatrix(int[][] matrix)
    {
        int rows = matrix.Length, cols = matrix[0].Length;
        _pre = new int[rows + 1, cols + 1];

        for (int r = 0; r < rows; r++)
        {
            for (int c = 0; c < cols; c++)
            {
                _pre[r + 1, c + 1] = matrix[r][c]
                                   + _pre[r, c + 1]
                                   + _pre[r + 1, c]
                                   - _pre[r, c];
            }
        }
    }

    public int SumRegion(int r1, int c1, int r2, int c2) =>
        _pre[r2 + 1, c2 + 1]
      - _pre[r1, c2 + 1]
      - _pre[r2 + 1, c1]
      + _pre[r1, c1];
}
```

*Build:* `O(R * C)` | *Query:* `O(1)`.

---

### 7. Advanced Pairings: Tree DFS & Monotonic Deque

#### 7A. Prefix Sum + Top-Down Tree DFS (*Path Sum III, LC 437*)

Remember from [Mastering Tree DFS in C#]({% post_url 2026-12-08-Mastering-Tree-DFS-In-CSharp-Bottom-Up-Vs-Top-Down %}) that **Top-Down DFS** passes ancestor state downward? Any downward path in a binary tree is just a 1D array from the root to the current node! Combine `runningSum` + `Dictionary<long, int>` with **backtracking** so sibling subtrees don't see each other's prefixes:

```csharp
public int PathSum(TreeNode? root, int targetSum)
{
    var prefixCounts = new Dictionary<long, int> { [0] = 1 };
    return Dfs(root, 0);

    int Dfs(TreeNode? node, long runningSum)
    {
        if (node == null) return 0;

        runningSum += node.val;
        int count = prefixCounts.GetValueOrDefault(runningSum - targetSum);

        // Push current prefix for descendants
        prefixCounts[runningSum] = prefixCounts.GetValueOrDefault(runningSum) + 1;

        count += Dfs(node.left, runningSum);
        count += Dfs(node.right, runningSum);

        // Backtrack: remove current prefix before returning to sibling branch!
        prefixCounts[runningSum]--;
        return count;
    }
}
```

#### 7B. Prefix Sum + Monotonic Deque (*Shortest Subarray with Sum at Least K, LC 862*)

When an array has **negative numbers** (breaking Sliding Window) **AND** asks for an **inequality** like `sum >= k` (breaking exact HashMap lookup), build `prefix[0..n]` and maintain a **monotonically increasing deque** of candidate start indices:
- Pop from the **front** while `prefix[j] - prefix[dq.First] >= k` (we found a valid shortest window for that start index—it can never produce a shorter window later!).
- Pop from the **back** while `prefix[dq.Last] >= prefix[j]` (an earlier index with a larger-or-equal prefix sum is strictly worse than `j` for every future right endpoint).

```csharp
public int ShortestSubarray(int[] nums, int k)
{
    int n = nums.Length;
    long[] prefix = new long[n + 1];
    for (int i = 0; i < n; i++)
        prefix[i + 1] = prefix[i] + nums[i];

    // C# standard deque via LinkedList<int> storing candidate start indices
    var deque = new LinkedList<int>();
    int minLen = n + 1;

    for (int j = 0; j <= n; j++)
    {
        // 1. Pop valid shortest windows from the front
        while (deque.Count > 0 && prefix[j] - prefix[deque.First!.Value] >= k)
        {
            minLen = Math.Min(minLen, j - deque.First.Value);
            deque.RemoveFirst();
        }

        // 2. Keep prefix values strictly increasing from front to back
        while (deque.Count > 0 && prefix[deque.Last!.Value] >= prefix[j])
        {
            deque.RemoveLast();
        }

        deque.AddLast(j);
    }

    return minLen <= n ? minLen : -1;
}
```

*Time:* `O(n)` (each index enters and leaves the deque at most once) | *Space:* `O(n)`.

#### 7C. Bonus Variant: Prefix XOR (*XOR Queries of a Subarray, LC 1310*)

Because `a ^ a == 0` and `a ^ 0 == a`, XOR is its own inverse—meaning the exact same `n + 1` prefix template works with `^` instead of `+` and `-`:

```csharp
public int[] XorQueries(int[] arr, int[][] queries)
{
    int[] preXor = new int[arr.Length + 1];
    for (int i = 0; i < arr.Length; i++)
        preXor[i + 1] = preXor[i] ^ arr[i];

    int[] ans = new int[queries.Length];
    for (int i = 0; i < queries.Length; i++)
    {
        int l = queries[i][0], r = queries[i][1];
        ans[i] = preXor[r + 1] ^ preXor[l]; // Cancels arr[0..l-1] in O(1)!
    }
    return ans;
}
```

---

## Common Pitfalls to Avoid in C#

1. **Forgetting the empty-prefix sentinel (`{ [0] = 1 }` or `{ [0] = -1 }`).**
   Without seeding `0`, you will miss every valid subarray that starts at index `0`.
2. **Updating the `Dictionary` before querying `runningSum - k`.**
   If `k == 0`, inserting `runningSum` first causes the current index to match *itself*, counting an empty subarray as a valid hit. Always **query first, then insert**.
3. **Negative modulo in C# (`-1 % k == -1`).**
   Always write `((runningSum % k) + k) % k` when keying a dictionary by remainder.
4. **`int` overflow on cumulative sums.**
   An array of `10^5` integers up to `10^9` sums to `10^14`, which overflows a 32-bit `int` (`~2.1 × 10^9`). Default to **`long`** for `runningSum` and `_prefix[]`.
5. **Forgetting to backtrack the `Dictionary` in Tree DFS.**
   Unlike a value-type `long runningSum`, a `Dictionary` is a reference type shared across recursive calls—decrement `prefixCounts[runningSum]--` before returning up the tree.

---

## How to Practice Prefix Sum (Curated LeetCode Roadmap)

Reading templates builds familiarity, but recognizing **which** pairing to reach for under interview time pressure comes from deliberate, tiered practice.

### The 30-Second Pre-Coding Drill

Before writing a single line of code on any Prefix Sum problem, force yourself to answer three questions out loud:

1. **What is my prefix state?** (Raw sum, transformed `+1/-1` sum, `sum % k`, `XOR`, or 2D rectangle?)
2. **What does my `Dictionary` value store?** (Frequency `count` for *"how many?"*, or earliest `index` for *"longest?"*?)
3. **What is my sentinel seed?** (`prefix[0] = 0`, `{ [0] = 1 }` for counts, or `{ [0] = -1 }` for lengths?)

### 4-Tier Practice Ladder

Work through these in order—each tier introduces one new pairing on top of the previous one:

| Tier | Problem (LeetCode) | Pairing Practiced | What to Pay Attention To |
| :--- | :--- | :--- | :--- |
| **Tier 1: Fundamentals** | **LC 303** – Range Sum Query Immutable<br/>**LC 724** – Find Pivot Index<br/>**LC 1310** – XOR Queries of a Subarray | Static 1D Prefix Sum & Prefix XOR | Use the `n + 1` sentinel array so `L = 0` needs zero special cases. |
| **Tier 2: HashMap & Math** | **LC 560** – Subarray Sum Equals K<br/>**LC 525** – Contiguous Array<br/>**LC 974** – Subarray Sums Divisible by K<br/>**LC 523** – Continuous Subarray Sum | Prefix Sum + `Dictionary` + Modulo | Query *before* inserting; contrast `{ [0] = 1 }` vs `{ [0] = -1 }`; normalize negative `% k` in C#. |
| **Tier 3: Power Pairings** | **LC 238** – Product of Array Except Self<br/>**LC 1109** – Corporate Flight Bookings<br/>**LC 1094** – Car Pooling<br/>**LC 528** – Random Pick with Weight<br/>**LC 304** – Range Sum Query 2D | Suffix, Difference Array, Binary Search, 2D Grid | Recognize when range *updates* call for a Difference Array and positive weights guarantee sorted prefixes. |
| **Tier 4: Advanced / Hard** | **LC 437** – Path Sum III<br/>**LC 1074** – Number of Submatrices That Sum to Target<br/>**LC 862** – Shortest Subarray with Sum at Least K | Tree DFS, 2D-to-1D Reduction, Monotonic Deque | Backtracking the `Dictionary` in trees; collapsing 2D row pairs into LC 560; deque monotonicity with negatives. |

> **Practice Tip:** Once you solve **LC 560** (*Subarray Sum Equals K*) cleanly from memory, immediately solve **LC 525**, **LC 974**, and **LC 437** back-to-back in the same session. Seeing the exact same 12-line `Dictionary` loop solve arrays, binary balance, modulo arithmetic, and binary trees will permanently lock in the pattern.

---

## Cheat Sheet: Picking the Right Prefix Sum Pairing in 10 Seconds

| Clue in the Problem Statement | Pairing to Use | Key Mechanism / Seed |
| :--- | :--- | :--- |
| "Multiple static range sum queries `[L..R]`" | **1D Prefix Sum** | `prefix[n + 1]`, `prefix[R + 1] - prefix[L]` |
| "Count subarrays with sum == `k`" (with negatives) | **Prefix Sum + HashMap (Count)** | `Dictionary<long, int> { [0] = 1 }` |
| "Longest subarray with sum == `k` / equal 0s & 1s" | **Prefix Sum + HashMap (First Index)** | `Dictionary<long, int> { [0] = -1 }`, transform `0 -> -1` |
| "Subarray sum divisible by `k`" | **Prefix Sum + Modulo + HashMap** | Normalize `((sum % k) + k) % k`, seed `{ [0] = 1 }` |
| "Subarray XOR equals `k` / even vowel counts" | **Prefix XOR / Bitmask + HashMap** | `prefix[R+1] ^ prefix[L] == k` (`XOR` is its own inverse) |
| "Product / max / min excluding index `i`" | **Prefix + Suffix Passes** | Left-to-right pass × right-to-left pass (`O(1)` extra space) |
| "Weighted random pick / positive subarray threshold" | **Prefix Sum + Binary Search** | Positive numbers guarantee sorted `prefix[]` |
| "Apply `m` range additions `[L..R] += val`, then read" | **Difference Array** | `diff[L] += v; diff[R + 1] -= v;` then 1 Prefix Sum pass |
| "Submatrix sum queries" | **2D Prefix Sum** | Inclusion–Exclusion on `(R + 1) × (C + 1)` grid |
| "Downward tree paths summing to `k`" | **Prefix Sum + Top-Down Tree DFS** | `Dictionary` + backtrack `counts[sum]--` on return |
| "Shortest subarray with sum `>= k`" (with negatives) | **Prefix Sum + Monotonic Deque** | Increasing prefix deque; pop front on hit, pop back on dip |

Next time you see *"contiguous subarray"* and spot negative numbers or repeated range operations, don't force a Sliding Window—write down `prefix[j] - prefix[i]`, rearrange the equation, and let the companion data structure fall straight into place.

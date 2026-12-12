---
layout: post
title: "Halving the Problem Space: Decrease and Conquer, Binary Search, BSTs, and Segment Trees in C#"
description: "A practical C# guide to binary search and bounds, monotonic search spaces, BST search and deletion, and segment trees for mutable range queries, with implementations and complexity trade-offs."
date: 2026-12-10 17:07:00 -0800
categories: [csharp, algorithms]
tags: [csharp, algorithms, data-structures, binary-search, binary-search-tree, segment-tree, interview-prep]
---

# Halving the Problem Space: A Complete Guide to Decrease and Conquer, Binary Search, BSTs, and Segment Trees (in C#)

Searching through an unordered collection hits a hard theoretical ceiling: without ordering or structure, any algorithm must inspect elements one by one, locking it into linear `O(n)` time. Introduce ordering—whether across a flat array, a pointer-based tree, or an interval hierarchy—and you unlock **decrease and conquer**.

Decrease and conquer solves a problem by reducing it to a single smaller subproblem, recursively or iteratively. When each step discards half of the remaining search space using constant `O(1)` work, linear scans collapse into logarithmic `O(log n)` lookups. This guide traces that principle across three foundational structures—**Binary Search** for static sorted spaces, **Binary Search Trees (BSTs)** for dynamic ordered sets, and **Segment Trees** for mutable range aggregations—with practical C# implementations. Segment trees share the halving idea, but construction and range queries can visit both children, so they are not strictly decrease-and-conquer algorithms.

---

## 1. The Decrease and Conquer Paradigm

Unlike **divide and conquer**—which splits a problem into multiple independent subproblems that must all be solved and merged—**decrease and conquer** focuses exclusively on one smaller subproblem per step.

When every step halves the problem size with `O(1)` decision or combination overhead, the runtime follows a clean recurrence relation:

`T(n) = T(n/2) + O(1)`

Solving this recurrence yields `O(log n)` time. Beyond theoretical elegance, mastering this paradigm pays high practical dividends: binary search and binary search trees are recurring topics in technical interviews.

The core engineering question is *how* your data behaves: static arrays, dynamic ordered collections, and mutable interval aggregates each impose different constraints—and each calls for a specialized logarithmic structure.

---

## 2. Binary Search: Sorted Arrays, Bounds, and Monotonicity

Binary search is the canonical realization of decrease and conquer. Given a sorted array or string of length `n`, comparing a target against the midpoint immediately eliminates half of the remaining elements.

### One Closed-Interval Template

The binary-search implementations below consistently use **inclusive bounds `[left, right]`**, `while (left <= right)`, and `mid = left + (right - left) / 2`. Boundary searches also keep an explicit **`ans`**, so you do not need to infer the answer from the final pointer positions.

| Goal | When the midpoint qualifies | Where to search next | Initial `ans` |
| --- | --- | --- | --- |
| Exact match | Return immediately | Otherwise discard the half that cannot contain the target | Not needed |
| First qualifying value / minimize an answer | Save `ans = mid` | `right = mid - 1` | A problem-specific fallback, such as `nums.Length` for an insertion index |
| Last qualifying value / maximize an answer | Save `ans = mid` | `left = mid + 1` | A problem-specific fallback, such as `0` for zero complete rows |

The bounds, predicate, fallback, and direction of the successful branch depend on the problem. Rotated-array target search retains this loop and midpoint, but needs extra logic to identify the sorted half; duplicate ties can require shrinking by one. BST and segment-tree traversals later in the article are different algorithms and do not use this array-search template.

### 2.1 Exact-Target Search and Overflow-Safe Midpoints

In the standard formulation, two inclusive pointers `left` and `right` start at `0` and `nums.Length - 1`—for example, searching for `t = 7` in `[1, 3, 4, 6, 7, 8, 10, 13, 14, 18, 19, 21, 24, 37, 40, 45, 71]`. While `left <= right`, we evaluate the middle element and either return `mid`, narrow right (`left = mid + 1`), or narrow left (`right = mid - 1`). Once `left > right`, the search space is exhausted and we return `-1`. No `ans` is necessary because a match returns immediately.

```csharp
public static int StandardBinarySearch(int[] nums, int target)
{
    int left = 0;
    int right = nums.Length - 1;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (nums[mid] == target)
            return mid;
        else if (nums[mid] < target)
            left = mid + 1;
        else
            right = mid - 1;
    }
    return -1;
}

```

In C#, where `int` is a 32-bit signed integer (`int.MaxValue` = 2,147,483,647), computing `left + (right - left) / 2` is not merely stylistic: for nonnegative array indices, it avoids the overflow that `(left + right) / 2` can cause. In an unchecked context, overflowing addition wraps around; in a checked context, it throws `OverflowException`.

### 2.2 Lower Bound and Upper Bound

Exact-target binary search breaks down as soon as you need **duplicates**, **ranges**, or **insertion points**. Consider `nums = [1, 3, 4, 4, 4, 4, 6, 7, 8]`:

* Standard binary search for `t = 4` lands on an arbitrary middle occurrence (index `4`), not the first or last `4`.
* Standard binary search for a missing value like `t = 5` returns `-1`, throwing away where `5` belongs.

**Lower Bound** and **Upper Bound** solve every sorted-array boundary problem cleanly by partitioning the array into three contiguous regions for any target `t`:

```text
Index:    0   1   2   3   4   5   6   7   8   (n = 9)
Value:  [ 1,  3,  4,  4,  4,  4,  6,  7,  8 ]
         |<----->|<------------->|<-------->|
            < 4        == 4          > 4
                  ^               ^
          LowerBound(4) = 2   UpperBound(4) = 6
```

* **`LowerBound(nums, t)`** — first index `i` where `nums[i] >= t` (returns `n` if all elements are `< t`).
* **`UpperBound(nums, t)`** — first index `i` where `nums[i] > t` (returns `n` if all elements are `<= t`).

| Property | `LowerBound(nums, t)` | `UpperBound(nums, t)` |
| --- | --- | --- |
| **Predicate** | `nums[mid] >= target` | `nums[mid] > target` |
| **Finds** | First index `>= t` | First index `> t` |
| **If `t` is present** | First occurrence of `t` | One past the last occurrence of `t` |
| **If `t` is missing** | Sorted insertion index | Same sorted insertion index (`l == u`) |
| **All elements `< t`** | Returns `nums.Count` | Returns `nums.Count` |
| **All elements `> t`** | Returns `0` | Returns `0` |

Notice the **only** difference in code between the two is a single character: `>=` vs. `>`. Using `IReadOnlyList<int>` lets the exact same helpers work on both `int[]` and `List<int>`:

```csharp
// First index where nums[i] >= target (or nums.Count if none)
public static int LowerBound(IReadOnlyList<int> nums, int target)
{
    int left = 0;
    int right = nums.Count - 1;
    int ans = nums.Count;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (nums[mid] >= target)
        {
            ans = mid;
            right = mid - 1;
        }
        else
        {
            left = mid + 1;
        }
    }
    return ans;
}

// First index where nums[i] > target (or nums.Count if none)
public static int UpperBound(IReadOnlyList<int> nums, int target)
{
    int left = 0;
    int right = nums.Count - 1;
    int ans = nums.Count;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (nums[mid] > target)
        {
            ans = mid;
            right = mid - 1;
        }
        else
        {
            left = mid + 1;
        }
    }
    return ans;
}
```

#### Step-by-Step Trace on `[1, 3, 4, 4, 4, 4, 6, 7, 8]` (`ans` starts at `9`)

| Call | Step 0 | Step 1 | Step 2 | Exit & Result |
| --- | --- | --- | --- | --- |
| **`LowerBound(4)`** | `L=0, R=8, mid=4` (`4 >= 4`): `ans=4, R=3` | `L=0, R=3, mid=1` (`3 < 4`): `L=2` | `L=2, R=3, mid=2` (`4 >= 4`): `ans=2, R=1` | `L=2 > R=1` → **`2`** |
| **`UpperBound(4)`** | `L=0, R=8, mid=4` (`4 <= 4`): `L=5` | `L=5, R=8, mid=6` (`6 > 4`): `ans=6, R=5` | `L=5, R=5, mid=5` (`4 <= 4`): `L=6` | `L=6 > R=5` → **`6`** |
| **`LowerBound(5)`** | `L=0, R=8, mid=4` (`4 < 5`): `L=5` | `L=5, R=8, mid=6` (`6 >= 5`): `ans=6, R=5` | `L=5, R=5, mid=5` (`4 < 5`): `L=6` | `L=6 > R=5` → **`6`** |

#### Every Boundary Query in One Line

Once you have `LowerBound` and `UpperBound`, you never need to invent custom binary search loops for duplicates, predecessors, successors, or counts:

| What you want | Expression | Out-of-bounds / missing value |
| --- | --- | --- |
| First `>= t` (ceiling index) | `LowerBound(nums, t)` | `n` if all `< t` |
| First `> t` (strict successor index) | `UpperBound(nums, t)` | `n` if all `<= t` |
| Last `< t` (strict predecessor index) | `LowerBound(nums, t) - 1` | `-1` if all `>= t` |
| Last `<= t` (floor index) | `UpperBound(nums, t) - 1` | `-1` if all `> t` |
| First exact match `== t` | `int i = LowerBound(nums, t);` then check `i < n && nums[i] == t` | `-1` if absent |
| Last exact match `== t` | `int i = UpperBound(nums, t) - 1;` then check `i >= 0 && nums[i] == t` | `-1` if absent |
| Frequency of `t` | `UpperBound(nums, t) - LowerBound(nums, t)` | `0` if absent |
| Count of values in `[lo, hi]` | `UpperBound(nums, hi) - LowerBound(nums, lo)` | `0` if none |

```csharp
public static int FirstOccurrence(int[] nums, int target)
{
    int i = LowerBound(nums, target);
    return i < nums.Length && nums[i] == target ? i : -1;
}

public static int LastOccurrence(int[] nums, int target)
{
    int i = UpperBound(nums, target) - 1;
    return i >= 0 && nums[i] == target ? i : -1;
}

public static int CountOccurrences(int[] nums, int target) =>
    UpperBound(nums, target) - LowerBound(nums, target);
```

#### How This Maps to .NET's Built-In `BinarySearch`

`Array.BinarySearch(nums, target)` and `List<T>.BinarySearch(target)` only perform standard binary search:

* When `target` is **missing**, they return a negative number whose bitwise complement (`~idx`) is the exact sorted insertion index (identical to both `LowerBound` and `UpperBound` for absent keys).
* When `target` is **present with duplicates**, .NET makes **no guarantee** about *which* duplicate index is returned.

Whenever you need deterministic leftmost or rightmost insertion around duplicates, reuse `LowerBound` and `UpperBound` directly:

```csharp
// Insert before existing duplicates (like Python's bisect.insort_left)
public static void InsortLeft(List<int> list, int value) =>
    list.Insert(LowerBound(list, value), value);

// Insert after existing duplicates (like Python's bisect.insort_right)
public static void InsortRight(List<int> list, int value) =>
    list.Insert(UpperBound(list, value), value);
```

Finding the insertion index takes `O(log n)` time, though `List<T>.Insert` still takes `O(n)` worst-case time because it shifts trailing elements.

### 2.3 Monotonic Sequences, Predicates, and Slopes (Which Half to Discard)

Binary search does not require an explicit ascending array—it only requires a **monotonic** sequence or boolean predicate that transitions **once**. You do not need to memorize new code: just flip which half you discard based on the slope (**increasing** vs. **decreasing**) and whether you want the **first** or **last** qualifying index.

#### The Two Monotonic Shapes at a Glance

```text
Shape A — Find FIRST true (minimize):      [ F, F, F, T, T, T ]
                                                      ^ ans -> save & go LEFT (right = mid - 1)

Shape B — Find LAST true (maximize):       [ T, T, T, F, F, F ]
                                                   ^ ans -> save & go RIGHT (left = mid + 1)
```

| Pattern | Boolean / Value Shape | Goal | When `mid` qualifies | When `mid` fails |
| --- | --- | --- | --- | --- |
| **Increasing array (`>= target`)** | `[ F, F, ..., T, T ]` | First `>= target` | `ans = mid; right = mid - 1;` | `left = mid + 1;` |
| **Decreasing array (`<= target`)** | `[ F, F, ..., T, T ]` | First `<= target` | `ans = mid; right = mid - 1;` | `left = mid + 1;` |
| **Decreasing array (`>= target`)** | `[ T, T, ..., F, F ]` | Last `>= target` | `ans = mid; left = mid + 1;` | `right = mid - 1;` |
| **Increasing feasibility `ok(x)`** | `[ F, F, ..., T, T ]` | Smallest valid `x` | `ans = mid; right = mid - 1;` | `left = mid + 1;` |
| **Decreasing feasibility `ok(x)`** | `[ T, T, ..., F, F ]` | Largest valid `x` | `ans = mid; left = mid + 1;` | `right = mid - 1;` |
| **Mountain / Bitonic peak** | `Rising -> Peak -> Falling` | Peak index | If `arr[mid] < arr[mid + 1]`: `left = mid + 1;` | Else: `right = mid;` (`while (left < right)`) |

#### 1. Searching a Monotonic Array (Increasing vs. Decreasing)

* **Monotonically Increasing (`nums[0] <= nums[1] <= ...`):** Larger indices hold larger values.
  * If `nums[mid] < target`: `target` must sit to the **right** → `left = mid + 1`.
  * If `nums[mid] >= target`: `mid` qualifies as a candidate lower bound → save `ans = mid` and search **left** (`right = mid - 1`).
* **Monotonically Decreasing (`nums[0] >= nums[1] >= ...`):** Larger indices hold **smaller** values—so the movement direction reverses!
  * To find the **last** index where `nums[i] >= target` (`T, T, ..., F, F`): if `nums[mid] >= target`, save `ans = mid` and search **right** (`left = mid + 1`); if `nums[mid] < target`, everything right of `mid` is even smaller, so discard the right half (`right = mid - 1`).
  * To find the **first** index where `nums[i] <= target` (`F, F, ..., T, T`): if `nums[mid] <= target`, save `ans = mid` and search **left** (`right = mid - 1`); else move **right** (`left = mid + 1`) to reach smaller values:

```csharp
// Finds first index i where nums[i] <= target in a non-increasing (decreasing) array
public static int FirstAtMostDecreasing(int[] nums, int target)
{
    int left = 0, right = nums.Length - 1;
    int ans = nums.Length;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (nums[mid] <= target)
        {
            ans = mid;          // Earlier index may still be <= target
            right = mid - 1;
        }
        else
        {
            left = mid + 1;     // Need smaller values -> move right
        }
    }
    return ans;
}
```

#### 2. Monotonic Predicates (`false -> true` vs. `true -> false`)

In **binary search on the answer**, "monotonic" means your feasibility check `ok(x)` never zig-zags—it flips **once** across `[lo, hi]`:

* **Increasing feasibility (`F, F, ..., T, T`):** Larger `x` makes `ok(x)` easier to satisfy (e.g., minimum shipping capacity `cap` where `CanShip(cap)` turns `true` at some threshold and stays `true`). Save `ans = mid` when `ok(mid)` is `true` and search **left** (`right = mid - 1`) to find the **smallest** `true`.
* **Decreasing feasibility (`T, T, ..., F, F`):** Smaller `x` makes `ok(x)` easier to satisfy (e.g., maximum wood-cut height `h` or max distance where `CanCut(h)` is `true` for low values and turns `false` once `h` is too large). Save `ans = mid` when `ok(mid)` is `true` and search **right** (`left = mid + 1`) to find the **largest** `true`:

```csharp
// Monotonic true -> false predicate: finds largest x in [lo, hi] where ok(x) is true
public static int LastTrueDecreasing(int lo, int hi, Func<int, bool> ok)
{
    int left = lo, right = hi;
    int ans = -1;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (ok(mid))
        {
            ans = mid;          // mid works; try larger x to the right
            left = mid + 1;
        }
        else
        {
            right = mid - 1;    // mid failed; must go smaller to the left
        }
    }
    return ans;
}
```

#### 3. Mountain / Bitonic Arrays (`Increasing -> Peak -> Decreasing`)

A unimodal (mountain) array strictly rises (`arr[i] < arr[i + 1]`) up to a peak, then strictly falls (`arr[i] > arr[i + 1]`). Comparing `arr[mid]` with its neighbor `arr[mid + 1]` tells you which slope you are on:

* **`arr[mid] < arr[mid + 1]`:** You are on the **rising** slope, so the peak lies strictly to the **right** (`left = mid + 1`).
* **`arr[mid] > arr[mid + 1]`:** You are on the **falling** slope (or at the peak itself), so the peak is at `mid` or to the **left** (`right = mid`).

Notice this uses `while (left < right)` so `mid + 1` is always in bounds and the loop converges directly onto the peak at `left == right`:

```csharp
public static int PeakIndexInMountain(int[] arr)
{
    int left = 0, right = arr.Length - 1;

    while (left < right)
    {
        int mid = left + (right - left) / 2;
        if (arr[mid] < arr[mid + 1])
        {
            left = mid + 1;     // Rising slope -> peak is strictly right
        }
        else
        {
            right = mid;        // Falling slope -> peak is at mid or left
        }
    }
    return left;
}
```

> **Sanity Check Before You Run:** Whenever you write the `else` branch, ask: *"If `mid` is not the answer (or if I move in that direction), am I guaranteed never to step over the true boundary?"* That single check catches slope reversals before you even run the code.

---

### 2.4 Classic Applications: First Bad Version, Rotated Arrays, and Monotonic Functions

#### First Bad Version (LeetCode 278)

Suppose versions `1..n` follow a rule where every version after a faulty release is also bad (e.g., for `n = 5` and first bad version `4`, `IsBadVersion(3)` is `false` while `4` and `5` are `true`). Assume `n >= 1` and at least one bad version exists, as in the problem's contract. Mapping the API across `[1, n]` produces a monotonic boolean sequence `[F, ..., F, T, ..., T]`. Finding the first bad version is identical to finding the lower bound of `true`:

```csharp
public int FirstBadVersion(int n, Func<int, bool> isBadVersion)
{
    int left = 1;
    int right = n;
    int ans = n;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (isBadVersion(mid))
        {
            ans = mid;
            right = mid - 1;
        }
        else
        {
            left = mid + 1;
        }
    }
    return ans;
}

```

#### Search in Rotated Sorted Array (LeetCode 33 & 81)

Rotating a distinct ascending array like `[0, 1, 2, 4, 5, 6, 7]` at an unknown pivot produces arrays like `[4, 5, 6, 7, 0, 1, 2]` or `[7, 0, 1, 2, 4, 5, 6]`. Rotation introduces at most one drop between a peak `a_h` and trough `a_l`, splitting the array into two ascending runs. Therefore, for any midpoint `mid`, **at least one half is guaranteed to be sorted**:

* If `nums[left] < nums[mid]`, the left half is sorted; search left if `nums[left] <= target && target < nums[mid]`, otherwise search right.
* If `nums[left] > nums[mid]`, the right half is sorted; search right if `nums[mid] < target && target <= nums[right]`, otherwise search left.
* If `nums[left] == nums[mid]` (in a distinct array, this happens only when `left == mid`, e.g., `[1, 3]`), move right (`left++`).

This is still an **exact-match** search, so it returns immediately on a hit rather than saving `ans`. The closed interval and midpoint stay the same; choosing which half to discard requires the additional sorted-half checks.

```csharp
public static int RotatedBinarySearch(int[] nums, int target)
{
    int left = 0;
    int right = nums.Length - 1;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (nums[mid] == target)
            return mid;

        // Left half is sorted
        if (nums[left] < nums[mid])
        {
            if (nums[left] <= target && target < nums[mid])
                right = mid - 1;
            else
                left = mid + 1;
        }
        // Right half is sorted
        else if (nums[left] > nums[mid])
        {
            if (nums[mid] < target && target <= nums[right])
                left = mid + 1;
            else
                right = mid - 1;
        }
        // left == mid (distinct array) or ambiguous duplicate boundary
        else
        {
            left++;
        }
    }
    return -1;
}

```

When duplicates are allowed (LeetCode 81), `nums[left] == nums[mid]` becomes genuinely ambiguous: in `[1, 3, 1, 1, 1]` the target `3` lies left, while in `[1, 1, 3]` it lies right. Incrementing `left++` safely resolves the tie, degrading worst-case complexity to `O(n)` when nearly all elements are identical.

#### Solving Monotonic Functions: Arranging Coins (LeetCode 441)

A monotonic function on a suitable search interval (such as `y = x`, `y = x^2 + 1` for `x >= 0`, or `y = sqrt(x)` for `x >= 0`) can be searched via a three-step framework:

1. Define a search space `[x_l, x_r]` for the input `x`.
2. For an **equation** on integers, use standard binary search to find `x_t` such that `f(x_t) = y_t`. For continuous domains, use floating-point bisection with an iteration limit or interval-width tolerance; an exact solution may not be representable.
3. For an **inequation**, use lower-bound or upper-bound search to find the first or last `x_t` satisfying the constraint.

In **Arranging Coins (L441)**, `n` coins are arranged in a staircase where row `k` has `k` coins, and we want the number of complete rows (e.g., `n = 5` completes 2 rows with 2 coins left over). Because `x` complete rows consume `x(x + 1) / 2` coins, we want the largest integer `x` satisfying:

`x(x + 1) / 2 <= n`

While a closed-form quadratic formula exists—`(int)((Math.Sqrt(1 + 8L * n) - 1) / 2)`—binary search solves it directly using the **last-qualifying-value** template over `[1, n]`. Whenever a row count fits, save it in `ans` and search right for a larger one. Initialize `ans = 0`, which also handles `n = 0`. Note the `long` arithmetic inside `IsValid` to prevent 32-bit multiplication overflow when `mid` is large:

```csharp
public static int ArrangeCoins(int n)
{
    bool IsValid(int row) => (long)row * (row + 1L) / 2 <= n;

    int left = 1;
    int right = n;
    int ans = 0;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (IsValid(mid))
        {
            ans = mid;
            left = mid + 1;
        }
        else
        {
            right = mid - 1;
        }
    }
    return ans;
}

```

### 2.4 Boundary Conventions, 2D Mapping, and Practice Roadmap

**Search Insert Position (LeetCode 35)** returns the target's index or its insertion slot (e.g., on `[1, 3, 5, 6]`: `5 -> 2`, `2 -> 1`, `7 -> 4`, `0 -> 0`). It uses the same closed interval and explicit `ans` as the other boundary searches, while preserving the exact-match early return. The problem assumes distinct sorted values:

```csharp
public static int SearchInsertInclusive(int[] nums, int target)
{
    int left = 0;
    int right = nums.Length - 1;
    int ans = nums.Length;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        if (nums[mid] == target)
            return mid;
        else if (nums[mid] > target)
        {
            ans = mid;
            right = mid - 1;
        }
        else
        {
            left = mid + 1;
        }
    }
    return ans;
}

```

This achieves `O(log n)` time and `O(1)` space without recursion. With the problem's distinct values, `LowerBound(nums, target)` also returns the same insertion index, so production code can reuse that helper.

You may encounter the alternative half-open convention `[left, right)`, with `right = nums.Length`, `while (left < right)`, and `right = mid`. It is valid, but the implementations here deliberately stick to the closed-interval template. **Do not mix the initialization, loop condition, or updates from the two conventions.**

In **Search a 2D Matrix (LeetCode 74)**, an `m x n` matrix where each row is sorted and every row begins strictly larger than the previous row's end behaves as a single 1D sorted array of length `m * n`. Mapping a 1D midpoint to `(mid / cols, mid % cols)` yields `O(log(m * n)) = O(log m + log n)` search with zero extra allocations. This example assumes non-null rows of equal length and a total element count that fits in `int`, as in the problem's constraints:

```csharp
public static bool SearchMatrix(int[][] matrix, int target)
{
    if (matrix is null || matrix.Length == 0 || matrix[0].Length == 0)
        return false;

    int rows = matrix.Length;
    int cols = matrix[0].Length;
    int left = 0;
    int right = rows * cols - 1;

    while (left <= right)
    {
        int mid = left + (right - left) / 2;
        int num = matrix[mid / cols][mid % cols];

        if (num == target)
            return true;
        else if (num < target)
            left = mid + 1;
        else
            right = mid - 1;
    }
    return false;
}

```

To drill all three binary search archetypes, practice across these clusters:

* **Standard & Bounds:** Binary Search (L704), Search Insert Position (L35), Valid Triangle Number (L611)
* **Rotated Arrays:** Search in Rotated Sorted Array (L33, L81), Find Minimum in Rotated Sorted Array (L153, L154)
* **Search on Result Space / Monotonic Functions:** Sqrt(x) (L69), Valid Perfect Square (L367), Arranging Coins (L441), Russian Doll Envelopes (L354), Max Sum of Rectangle No Larger Than K (L363)

---

## 3. Binary Search Trees: Making Logarithmic Search Dynamic

A sorted array gives `O(log n)` search, but mutating it is costly: inserting or deleting an element forces shifting elements in `O(n)` linear time. **Binary Search Trees (BSTs)** remove that bottleneck by encoding sorted order into a dynamic tree structure, supporting search, insertion, deletion, min/max lookup, and predecessor/successor queries in `O(h)` time, where `h` is the tree height. A self-balancing BST guarantees `O(log n)` height; the plain BST below does not, and sorted insertion can produce `O(n)` height. BSTs underpin ordered dictionaries and sets; heaps are the usual choice for priority queues.

### 3.1 The BST Invariant and the Duplicate Dilemma

Unlike a heap's parent-child ordering, a standard BST enforces a subtree-wide invariant: for any node `x`, **all keys in `x`'s left subtree are strictly smaller than `x`'s key, and all keys in `x`'s right subtree are strictly larger**. Comparing a target against the current node discards an entire subtree, mirroring binary search. Moreover, an **in-order traversal** (`left -> root -> right`) visits every node in ascending sorted order, turning the BST into both a search structure and an incremental sorting algorithm.

```text
          8
        /   \
       3     10
      / \      \
     1   6      14
        / \    /
       4   7  13

```

**Handling Duplicates:** Relaxing the invariant to `l.key <= x.key < r.key` (or vice versa) introduces a structural pitfall: identical keys can end up separated across non-contiguous levels of the tree, complicating duplicate detection and deletion. A cleaner design is to **keep keys unique in the tree and store an occurrence counter on each node**, trading a few extra bytes per node for dramatically simpler tree operations.

### 3.2 Searching, Inserting, and Building in `O(h)` Time

Searching starts at the root and branches left or right until finding the target or hitting `null`, taking `O(h)` time where `h` is the tree height (`~ log n` when balanced). Because recursive search is tail-recursive, converting it to an iterative loop avoids stack frame overhead:

```csharp
public sealed class BiNode
{
    public int Val { get; set; }
    public BiNode? Left { get; set; }
    public BiNode? Right { get; set; }
    public BiNode? Parent { get; set; } // optional parent pointer

    public BiNode(int val) => Val = val;
}

public static BiNode? SearchRecursive(BiNode? root, int target)
{
    if (root is null || root.Val == target)
        return root;

    return target < root.Val
        ? SearchRecursive(root.Left, target)
        : SearchRecursive(root.Right, target);
}

public static BiNode? SearchIterative(BiNode? root, int key)
{
    while (root is not null && root.Val != key)
    {
        root = root.Val < key ? root.Right : root.Left;
    }
    return root;
}

```

Insertion follows the exact same path down to a `null` slot and attaches a new `BiNode(t)`. The iterative variant tracks a parent pointer `p` to handle an empty tree (`p is null`) or attach to `p.Left` / `p.Right`:

```csharp
public static BiNode InsertRecursive(BiNode? root, int t)
{
    if (root is null)
        return new BiNode(t);

    if (t < root.Val)
        root.Left = InsertRecursive(root.Left, t);
    else if (t > root.Val)
        root.Right = InsertRecursive(root.Right, t);

    return root;
}

public static BiNode InsertIterative(BiNode? root, int t)
{
    BiNode? parent = null;
    BiNode? curr = root;

    while (curr is not null)
    {
        if (curr.Val == t)
            return root!;

        parent = curr;
        curr = t > curr.Val ? curr.Right : curr.Left;
    }

    var newNode = new BiNode(t);
    if (parent is null)
        return newNode;

    if (t > parent.Val)
        parent.Right = newNode;
    else
        parent.Left = newNode;

    return root!;
}

```

Building a BST from a list of keys like `[8, 3, 10, 1, 6, 14, 4, 7, 13]` inserts each key sequentially, taking `O(n log n)` time if height stays logarithmic. For this unbalanced implementation, sorted input instead takes `O(n^2)` construction time. The examples keep keys unique and ignore duplicate insertions; an occurrence counter is a separate extension.

### 3.3 Navigating Order: Min, Max, Successor, and Predecessor

Because smaller keys always go left and larger keys always go right, the **minimum** is the leftmost node and the **maximum** is the rightmost node—both reachable in `O(h)` time:

```csharp
public static BiNode? Minimum(BiNode? root)
{
    while (root?.Left is not null)
        root = root.Left;
    return root;
}

public static BiNode? Maximum(BiNode? root)
{
    while (root?.Right is not null)
        root = root.Right;
    return root;
}

```

Finding the **in-order successor** (smallest key strictly greater than `x`) and **in-order predecessor** (largest key strictly smaller than `x`) avoids a linear scan—and with parent pointers, tree structure alone is enough without even comparing keys.

Using the BST `[8, 3, 10, 1, 6, 14, 4, 7, 13]`:

**Successor of `x`:**

* If `x` has a right subtree (e.g., node `3`), its successor is `Minimum(x.Right)` (node `4`).
* Otherwise, walk upward through ancestors to find the first **left-child-to-parent** edge; that parent is the successor. For a left child like `4`, its direct parent `6` is the successor. For a right child like `7`, climbing `7 -> 6 -> 3 -> 8` stops when `3` is seen as the left child of `8`, making `8` the successor. (Only the maximum node has no successor.)

* **Predecessor of `x`:** Completely symmetric—return `Maximum(x.Left)` if a left subtree exists; otherwise climb upward to the first **right-child-to-parent** edge.

Both operations can be implemented top-down (tracking the last left/right turn from the root with no parent pointers) or bottom-up using parent pointers:

```csharp
// --- Top-down (no parent pointers required) ---

public static BiNode? SuccessorInorder(BiNode? root, BiNode? node)
{
    if (node is null) return null;
    if (node.Right is not null) return Minimum(node.Right);

    BiNode? succ = null;
    while (root is not null)
    {
        if (node.Val < root.Val)
        {
            succ = root;
            root = root.Left;
        }
        else if (node.Val > root.Val)
        {
            root = root.Right;
        }
        else
        {
            break;
        }
    }
    return succ;
}

public static BiNode? PredecessorInorder(BiNode? root, BiNode? node)
{
    if (node is null) return null;
    if (node.Left is not null) return Maximum(node.Left);

    BiNode? pred = null;
    while (root is not null)
    {
        if (node.Val > root.Val)
        {
            pred = root;
            root = root.Right;
        }
        else if (node.Val < root.Val)
        {
            root = root.Left;
        }
        else
        {
            break;
        }
    }
    return pred;
}

// --- Bottom-up (using parent pointers) ---

public static BiNode? FindNodeAddParent(BiNode? root, int target)
{
    if (root is null || root.Val == target)
        return root;

    if (target < root.Val)
    {
        if (root.Left is not null) root.Left.Parent = root;
        return FindNodeAddParent(root.Left, target);
    }
    else
    {
        if (root.Right is not null) root.Right.Parent = root;
        return FindNodeAddParent(root.Right, target);
    }
}

private static BiNode? ClimbForSuccessor(BiNode? node)
{
    if (node?.Parent is null) return null;
    return node.Val < node.Parent.Val ? node.Parent : ClimbForSuccessor(node.Parent);
}

public static BiNode? SuccessorWithParent(BiNode? node)
{
    if (node is null) return null;
    return node.Right is not null ? Minimum(node.Right) : ClimbForSuccessor(node);
}

private static BiNode? ClimbForPredecessor(BiNode? node)
{
    if (node?.Parent is null) return null;
    return node.Val > node.Parent.Val ? node.Parent : ClimbForPredecessor(node.Parent);
}

public static BiNode? PredecessorWithParent(BiNode? node)
{
    if (node is null) return null;
    return node.Left is not null ? Maximum(node.Left) : ClimbForPredecessor(node);
}

```

Both approaches run in `O(h)` time: `O(log n)` when balanced, up to `O(n)` when skewed. The top-down examples assume `node` belongs to the supplied tree. The bottom-up examples require valid parent links: `FindNodeAddParent` fills them along the searched path in a freshly built tree. The insertion and deletion routines here do not maintain parent links, so use the top-down methods after mutations, or maintain all parent pointers as part of every mutation.

### 3.4 Surgical Node Deletion and Range Pruning

Deleting a node must preserve the BST invariant across three structural cases (referencing `[8, 3, 10, 1, 6, 14, 4, 7, 13]`):

1. **Leaf node (no children):** Simply remove it (e.g., `1`, `4`, `7`, or `13`).
2. **One child:** Replace the deleted node with its sole child (e.g., deleting `14` promotes `13` into its place).
3. **Two children:** Replace the node's value with either its **in-order successor** (minimum of `root.Right`) or **in-order predecessor** (maximum of `root.Left`), then remove that successor/predecessor from its original subtree (e.g., deleting `3` replaces it with `4` or `1`).

```csharp
private static (BiNode? MinNode, BiNode? UpdatedSubtree) ExtractMinimum(BiNode? root)
{
    if (root is null)
        return (null, null);

    if (root.Left is not null)
    {
        var (mini, updatedLeft) = ExtractMinimum(root.Left);
        root.Left = updatedLeft;
        return (mini, root);
    }

    // Return root.Right so any right subtree attached to the successor is preserved
    return (root, root.Right);
}

private static BiNode? DeleteNode(BiNode? root)
{
    if (root is null)
        return null;

    // Case 1: Leaf node
    if (root.Left is null && root.Right is null)
        return null;

    // Case 3: Two children -> copy successor value and remove successor
    if (root.Left is not null && root.Right is not null)
    {
        var (succ, updatedRight) = ExtractMinimum(root.Right);
        root.Val = succ!.Val;
        root.Right = updatedRight;
        return root;
    }

    // Case 2: One child -> promote the entire child subtree
    return root.Left ?? root.Right;
}

public static BiNode? Delete(BiNode? root, int target)
{
    if (root is null)
        return null;

    if (root.Val == target)
        return DeleteNode(root);

    if (target > root.Val)
        root.Right = Delete(root.Right, target);
    else
        root.Left = Delete(root.Left, target);

    return root;
}

```

> **Implementation note:** Returning `(root, root.Right)` in `ExtractMinimum` ensures we don't drop a right child attached to the successor, and returning `root.Left ?? root.Right` directly in Case 2 preserves the entire child subtree rather than copying a single value and severing grandchildren.

The BST invariant also enables **tree pruning** on range queries. In **Range Sum of BST (LeetCode 938)**—summing all node values in `[L, R]`—we skip entire branches whenever `root.Val` falls outside the interval:

```csharp
public static int RangeSumBst(BiNode? root, int low, int high)
{
    if (root is null)
        return 0;

    if (root.Val < low)  // entire left subtree is < low; prune it
        return RangeSumBst(root.Right, low, high);

    if (root.Val > high) // entire right subtree is > high; prune it
        return RangeSumBst(root.Left, low, high);

    return root.Val
         + RangeSumBst(root.Left, low, high)
         + RangeSumBst(root.Right, low, high);
}

```

While worst-case time remains `O(n)` when `[L, R]` spans the entire tree, pruning eliminates irrelevant subtrees on narrow queries. Pair BST mechanics with foundational traversal exercises to build fluency: Binary Tree Preorder/Inorder/Postorder (L144, L94, L145), N-ary Tree Traversals (L589, L590, L429), Zigzag Level Order (L103), and Construct Binary Tree from Preorder and Inorder Traversal (L105).

---

## 4. Segment Trees: Logarithmic Range Queries Over Dynamic Arrays

Binary Search and BSTs target individual keys. What if you need **contiguous range aggregations**—sum, minimum, maximum, greatest common divisor (GCD), or least common multiple (LCM) over `a[l..r]`—while array elements are continuously updated in place?

### 4.1 The Range Query Trade-Off

Naive approaches fail when arrays are large and updates are frequent:

* **Compute on the fly:** `O(1)` extra space and `O(1)` updates, but every query scans `O(n)` elements.
* **Precompute all ranges in a dictionary:** Expected `O(1)` queries, but storing all subarrays requires `O(n^2)` space, and updating a central element affects `O(n^2)` overlapping range entries in the worst case.

For sums, [prefix sums]({% post_url 2026-12-08-Mastering-Prefix-Sum-In-CSharp-Patterns-And-Combinations %}) provide `O(1)` queries with `O(n)` space, but a point update can require changing `O(n)` prefix entries.

A **Segment Tree** halves the index range itself, balancing all three dimensions: **`O(log n)` queries, `O(log n)` updates, and `O(n)` space**. Point updates follow a single path (decrease and conquer), while construction and range queries can split into two subproblems (divide and conquer).

### 4.2 Anatomy of a Static Full Binary Tree

A Segment Tree is a **static full binary tree**: once built for an array `A` of length `n`, its topology cannot be structurally reshaped, even though individual element values update in place. Its structure obeys four rules:

1. The root represents the entire array `A[0..n-1]`.
2. Each internal node represents a contiguous interval `A[i..j]` (`0 <= i < j < n`).
3. Each leaf represents a single element `A[i]` (`0 <= i < n`).
4. Every parent covering `[i, j]` splits at midpoint `m = (i + j) / 2`, assigning `[i, m]` to its left child and `[m + 1, j]` to its right child.

Halving the interval at every level gives `O(log n)` height. For `n > 0`, with `n` leaves and `n - 1` internal nodes, the tree contains **exactly `2n - 1` nodes**, guaranteeing `O(n)` space. Like a heap, it can be implemented explicitly with node objects or implicitly inside a flat array.

For `nums = [2, 9, 4, 5, 8, 7]` (Range Sum), the tree looks like this:

```text
                    [0..5]: 35
                 /              \
          [0..2]: 15          [3..5]: 20
           /      \            /      \
      [0..1]: 11  [2]: 4  [3..4]: 13  [5]: 7
       /     \             /     \
    [0]: 2  [1]: 9      [3]: 5  [4]: 8

```

### 4.3 Implementing Mutable Range Queries (LeetCode 307)

On `nums = [2, 9, 4, 5, 8, 7]`, `SumRange(0, 2)` returns `15`; calling `Update(1, 3)` changes index `1` from `9` to `3`; and a subsequent `SumRange(0, 2)` returns `9`.

The explicit node implementation splits cleanly into three recursive operations:

1. **Construction (`Build`) — `O(n)` time and space:** Recursively bisects `[s, e]` down to leaves (`s == e`), then merges `left.Val + right.Val` bottom-up.
2. **Range Query (`RangeQuery`) — `O(log n)` time:** Returns `root.Val` on an exact interval match (`s == i && e == j`). Otherwise, routes purely left (`j <= m`), purely right (`i > m`), or splits across the midpoint into `[i, m]` and `[m + 1, j]` and sums both results.
3. **Point Update (`Update`) — `O(log n)` time:** Walks down to leaf `[i, i]` (no split case required), overwrites `root.Val = val`, and backtracks to the root recomputing `root.Left.Val + root.Right.Val` in place.

```csharp
public sealed class SegmentTreeNode
{
    public int Val { get; set; }
    public int Start { get; }
    public int End { get; }
    public SegmentTreeNode? Left { get; set; }
    public SegmentTreeNode? Right { get; set; }

    public SegmentTreeNode(int val, int start, int end)
    {
        Val = val;
        Start = start;
        End = end;
    }
}

public sealed class NumArray
{
    private readonly int _n;
    private readonly SegmentTreeNode? _root;

    public NumArray(int[] nums)
    {
        ArgumentNullException.ThrowIfNull(nums);
        _n = nums.Length;
        _root = _n > 0 ? Build(nums, 0, _n - 1) : null;
    }

    private static SegmentTreeNode? Build(int[] nums, int s, int e)
    {
        if (s > e)
            return null;

        if (s == e)
            return new SegmentTreeNode(nums[s], s, e);

        int m = s + (e - s) / 2;
        var left = Build(nums, s, m)!;
        var right = Build(nums, m + 1, e)!;

        return new SegmentTreeNode(left.Val + right.Val, s, e)
        {
            Left = left,
            Right = right
        };
    }

    public void Update(int index, int val)
    {
        if (index < 0 || index >= _n)
            throw new ArgumentOutOfRangeException(nameof(index));

        Update(_root!, 0, _n - 1, index, val);
    }

    private static void Update(SegmentTreeNode root, int s, int e, int i, int val)
    {
        if (s == e && e == i)
        {
            root.Val = val;
            return;
        }

        int m = s + (e - s) / 2;
        if (i <= m)
            Update(root.Left!, s, m, i, val);
        else
            Update(root.Right!, m + 1, e, i, val);

        root.Val = root.Left!.Val + root.Right!.Val;
    }

    public int SumRange(int left, int right)
    {
        if (left < 0 || left >= _n)
            throw new ArgumentOutOfRangeException(nameof(left));
        if (right < left || right >= _n)
            throw new ArgumentOutOfRangeException(nameof(right));

        return RangeQuery(_root, left, right, 0, _n - 1);
    }

    private static int RangeQuery(SegmentTreeNode? root, int i, int j, int s, int e)
    {
        if (root is null)
            return 0;

        if (s == i && e == j)
            return root.Val;

        int m = s + (e - s) / 2;
        if (j <= m)
            return RangeQuery(root.Left, i, j, s, m);

        if (i > m)
            return RangeQuery(root.Right, i, j, m + 1, e);

        return RangeQuery(root.Left, i, m, s, m)
             + RangeQuery(root.Right, m + 1, j, m + 1, e);
    }
}

```

This example targets .NET 6 or later (`ArgumentNullException.ThrowIfNull`) with nullable reference types enabled. It accepts an empty array at construction, but rejects updates and range queries when no valid indices exist. The `int` sums assume all aggregates fit in 32 bits; use `long` for node values and query results when larger sums are possible.

Generalizing this template to **Range Minimum**, **Range Maximum**, or **GCD** queries requires changing the merge operation inside `Build`, `Update`, and the split branch of `RangeQuery`. If the implementation permits empty or disjoint queries, its identity value must also match the operation: `0` for sum and GCD, `int.MaxValue` for minimum, and `int.MinValue` for maximum.

A contiguous query remains `O(log n)` even when it splits: at each depth only the two boundary paths need further expansion, and fully covered intervals return their cached aggregates immediately.

---

## 5. Choosing the Right Logarithmic Structure

All three structures exploit ordered or hierarchical search spaces, trading structural flexibility against memory and update mechanics:

| Structure / Algorithm | Primary Problem Solved | Query / Search | Update / Insert / Delete | Space | Key Requirement |
| --- | --- | --- | --- | --- | --- |
| **Binary Search (Sorted Array)** | Exact match, lower/upper bounds, monotonic functions | `O(log n)` | `O(n)` (element shifting) | `O(1)` iterative | Sorted array or monotonic search space |
| **Binary Search Tree (BST)** | Dynamic ordered dictionary or set, ordered traversal | `O(h)`; `O(log n)` balanced, `O(n)` worst case | `O(h)`; `O(log n)` balanced, `O(n)` worst case | `O(n)` nodes | Left subtree `<` node `<` right subtree; balance needed for logarithmic height |
| **Segment Tree** | Dynamic range queries (sum, min, max, GCD, LCM) | `O(log n)` | `O(log n)` point update | `O(n)` (`2n - 1` nodes for `n > 0`) | Static full binary tree over fixed-length array |

When your data is static and sorted—or when the solution space itself is monotonic—**Binary Search** delivers `O(log n)` answers with constant extra memory. When keys arrive and depart dynamically while order still matters, a **Binary Search Tree** moves insertions and deletions into logarithmic time as long as balance is preserved. And when you need to aggregate arbitrary contiguous intervals over an array that mutates in place, a **Segment Tree** bisects the index space itself, converting linear scans into `O(log n)` tree traversals. Together, they illustrate how imposing the right structure turns brute-force linear work into logarithmic speed.
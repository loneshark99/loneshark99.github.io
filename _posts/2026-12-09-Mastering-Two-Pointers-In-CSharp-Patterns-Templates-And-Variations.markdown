---
layout: post
title: "Mastering Two Pointers in C#: The 4 Patterns, Templates, Classic Variations, and How to Spot Them"
description: "A complete C# interview-prep guide to the Two Pointer technique—interactive explorer, decision flowchart (Two Pointers vs. Sliding Window vs. Prefix Sum vs. Binary Search), all 4 reusable templates, 8 classic LeetCode solutions in C#, pitfalls, and a 4-tier practice roadmap."
date: 2026-12-09 15:11:00 -0800
categories: [csharp, algorithms]
tags: [csharp, algorithms, data-structures, two-pointers, sliding-window, leetcode, interview-prep]
---

# Mastering Two Pointers in C#: The 4 Patterns, Templates, Classic Variations, and How to Spot Them

The **Two-Pointer** technique is one of the highest-ROI patterns in coding interviews. Whenever a brute-force solution uses nested loops (`O(n²)`) or allocates an extra array (`O(n)` space), Two Pointers often collapses it to **`O(n)` time and `O(1)` extra space**.

The secret to mastering Two Pointers is not memorizing 30 separate problems—it is recognizing that almost every Two-Pointer question is one of **4 core patterns**, each driven by a simple invariant that tells you *which pointer to move next*.

> **Interactive Visualizer:** Step through all the pointer movements and C# templates live in the [**Two-Pointer Technique — C# Interview Prep Guide**](https://sites.google.com/view/two-pointer-technique/full-page-embed){:target="_blank" rel="noopener noreferrer"}.

---

## 1. How to Identify Which Technique Works (10-Second Decision Tree)

Before writing a `while (left < right)` loop, make sure Two Pointers is actually the right tool—and not **Sliding Window**, **Prefix Sum**, or **Binary Search**.

<div class="architecture-diagram" role="region" aria-label="Decision flowchart for choosing between Opposite Ends, Reader/Writer, Tortoise and Hare, Two Sequences, Sliding Window, Prefix Sum, and Binary Search" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TD
    Q1{"What structure / goal?"}
    Q2{"Are you tracking an aggregate<br/>over EVERYTHING between L & R<br/>(sum, char freq, distinct count)?"}
    Q3{"Negatives present?"}
    Q4{"Sorted array (or can sort)<br/>or symmetry from edges?"}
    Q5{"Need single element/threshold<br/>or a pair/triplet/area?"}

    TS["Pattern 4: Two Sequences<br/>i in A, j in B"]
    TH["Pattern 3: Tortoise & Hare<br/>slow += 1, fast += 2"]
    RW["Pattern 2: Reader / Writer<br/>slow (write), fast (scan)"]
    OE["Pattern 1: Opposite Ends<br/>left = 0, right = n - 1"]
    BS["Binary Search<br/>O(log n)"]
    SW["Sliding Window<br/>expand R, shrink L"]
    PS["Prefix Sum + HashMap<br/>(negatives break window)"]

    Q1 -->|"Two arrays / strings /<br/>interval lists"| TS
    Q1 -->|"Linked list cycle /<br/>middle / k-th from end"| TH
    Q1 -->|"In-place filter, dedup,<br/>or partition (O(1) space)"| RW
    Q1 -->|"Single array / string<br/>search or optimization"| Q2
    Q2 -->|Yes| Q3
    Q3 -->|No| SW
    Q3 -->|Yes| PS
    Q2 -->|"No (compare endpoints)"| Q4
    Q4 -->|Yes| Q5
    Q5 -->|"Pair / triplet / water / palindrome"| OE
    Q5 -->|"Single target / threshold"| BS

    classDef choice fill:#f3f4f6,stroke:#4b5563,color:#111827
    classDef tp fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef other fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef warn fill:#fef3c7,stroke:#d97706,color:#78350f
    class Q1,Q2,Q3,Q4,Q5 choice
    class OE,RW,TH,TS tp
    class BS,SW other
    class PS warn
```

</div>

*Diagram 1: Use this tree to distinguish the 4 Two-Pointer patterns from Sliding Window, [Prefix Sum]({% post_url 2026-12-08-Mastering-Prefix-Sum-In-CSharp-Patterns-And-Combinations %}), and Binary Search.*

### Key Distinction: Two Pointers vs. Sliding Window
- **Two Pointers** compares or swaps the **two endpoints** (`nums[left]`, `nums[right]`) or maintains a **write boundary** (`slow` vs. `fast`).
- **Sliding Window** is a specialized same-direction two-pointer where you maintain a **running aggregate over the entire subarray `[left..right]`** (sum, character frequency map, distinct count).

---

## 2. The 4 Reusable C# Templates

### Template 1: Opposite Ends (Converging)
*Sorted pair/triplet sums, palindromes, shrinking from widest span inward.*

```csharp
int left = 0, right = nums.Length - 1;
while (left < right)
{
    if (/* condition met */)
    {
        // record or return result, then move pointers:
        left++;
        right--;
    }
    else if (/* need a larger value / left wall is shorter */)
    {
        left++;
    }
    else
    {
        right--;
    }
}
```

### Template 2: Fast & Slow — In-Place Reader/Writer (Arrays)
*In-place filtering, deduplication, moving zeros, partitioning in `O(1)` space.*

```csharp
int slow = 0; // next write position (all indices < slow are valid!)
for (int fast = 0; fast < nums.Length; fast++)
{
    if (/* keep nums[fast] */)
    {
        nums[slow] = nums[fast];
        slow++;
    }
}
// Valid length is `slow`
```

### Template 3: Fast & Slow — Tortoise & Hare (Linked Lists)
*Cycle detection, middle of linked list, duplicate number in `[1..n]`.*

```csharp
ListNode? slow = head, fast = head;
while (fast != null && fast.next != null)
{
    slow = slow!.next;
    fast = fast.next.next;

    if (slow == fast)
    {
        // Cycle detected!
        break;
    }
}
```

### Template 4: Two Sequences (Parallel Pointers)
*Merging/intersecting two sorted arrays, subsequence checks, interval lists.*

```csharp
int i = 0, j = 0;
while (i < a.Length && j < b.Length)
{
    if (/* match / overlap */)
    {
        // process match
        i++;
        j++;
    }
    else if (a[i] < b[j]) i++;
    else j++;
}
```

---

## 3. Deep Dive: 8 Classic Interview Variations in C#

### 1. Fix-One + Opposite Ends + Duplicate Skipping — *3Sum (LC 15)*

**Why it works:** Sorting (`O(n log n)`) lets you fix `nums[i]` and solve the remaining `Two Sum` on `[i + 1 .. n - 1]` in `O(n)`—giving `O(n²)` total without a `HashSet` of triplets.

```csharp
public IList<IList<int>> ThreeSum(int[] nums)
{
    Array.Sort(nums);
    var res = new List<IList<int>>();

    for (int i = 0; i < nums.Length - 2; i++)
    {
        if (nums[i] > 0) break;                     // All remaining numbers are positive
        if (i > 0 && nums[i] == nums[i - 1]) continue; // Skip duplicate outer anchor

        int left = i + 1, right = nums.Length - 1;
        while (left < right)
        {
            int sum = nums[i] + nums[left] + nums[right];
            if (sum == 0)
            {
                res.Add(new List<int> { nums[i], nums[left], nums[right] });
                left++;
                right--;
                while (left < right && nums[left] == nums[left - 1]) left++;   // Skip dups
                while (left < right && nums[right] == nums[right + 1]) right--;
            }
            else if (sum < 0) left++;
            else right--;
        }
    }
    return res;
}
```

*Time:* `O(n²)` | *Space:* `O(1)` extra (ignoring output/sort stack).

---

### 2. Greedy Wall Shrink — *Container With Most Water (LC 11)* & *Trapping Rain Water (LC 42)*

**The Golden Invariant:** Area (or trapped water) is bottlenecked by the **shorter** wall (`Math.Min(height[left], height[right])`). Moving the *taller* wall inward shrinks width while keeping the bottleneck `<= shorter`, so it can **never** improve the answer. Therefore, **always move the shorter side**.

```csharp
// LC 11: Container With Most Water — O(n) time, O(1) space
public int MaxArea(int[] height)
{
    int left = 0, right = height.Length - 1, best = 0;
    while (left < right)
    {
        int h = Math.Min(height[left], height[right]);
        best = Math.Max(best, h * (right - left));

        if (height[left] < height[right]) left++;
        else right--;
    }
    return best;
}

// LC 42: Trapping Rain Water — O(n) time, O(1) space
public int Trap(int[] height)
{
    int left = 0, right = height.Length - 1;
    int leftMax = 0, rightMax = 0, water = 0;

    while (left < right)
    {
        if (height[left] <= height[right])
        {
            leftMax = Math.Max(leftMax, height[left]);
            water += leftMax - height[left]; // Guaranteed right side has a wall >= leftMax
            left++;
        }
        else
        {
            rightMax = Math.Max(rightMax, height[right]);
            water += rightMax - height[right];
            right--;
        }
    }
    return water;
}
```

---

### 3. In-Place Reader/Writer with `k`-Allowance — *Remove Duplicates II (LC 80)*

**Trick:** To keep at most `k = 2` duplicates in a sorted array, compare `nums[fast]` against `nums[slow - 2]` (the element 2 slots behind the write cursor)—never against `nums[fast - 2]`, which might already have been overwritten!

```csharp
public int RemoveDuplicates(int[] nums)
{
    int slow = 0;
    foreach (int val in nums)
    {
        if (slow < 2 || val != nums[slow - 2])
        {
            nums[slow] = val;
            slow++;
        }
    }
    return slow;
}
```

*Time:* `O(n)` | *Space:* `O(1)`. *(Change `2` to `1` and you get LC 26!)*

---

### 4. Three-Way Partition (Dutch National Flag) — *Sort Colors (LC 75)*

Maintain three regions using `low`, `mid`, `high`:
- `[0 .. low - 1]` → all `0`s
- `[low .. mid - 1]` → all `1`s
- `[mid .. high]` → **unclassified**
- `[high + 1 .. n - 1]` → all `2`s

```csharp
public void SortColors(int[] nums)
{
    int low = 0, mid = 0, high = nums.Length - 1;
    while (mid <= high)
    {
        if (nums[mid] == 0)
        {
            (nums[low], nums[mid]) = (nums[mid], nums[low]);
            low++;
            mid++;
        }
        else if (nums[mid] == 1)
        {
            mid++;
        }
        else // nums[mid] == 2
        {
            (nums[mid], nums[high]) = (nums[high], nums[mid]);
            high--;
            // CRITICAL: Do NOT increment mid here! The value swapped from `high` is uninspected.
        }
    }
}
```

---

### 5. Tortoise & Hare Cycle Entry — *Linked List Cycle II (LC 142)*

Once `slow` and `fast` collide inside the cycle, reset one pointer to `head` and advance **both by 1 step**. By Floyd's math (`distance(head -> entry) == distance(meeting -> entry) mod cycleLen`), they are guaranteed to meet at the **exact cycle start**.

```csharp
public ListNode? DetectCycle(ListNode? head)
{
    ListNode? slow = head, fast = head;
    while (fast != null && fast.next != null)
    {
        slow = slow!.next;
        fast = fast.next.next;

        if (slow == fast)
        {
            slow = head; // Phase 2: walk both 1 step at a time
            while (slow != fast)
            {
                slow = slow!.next;
                fast = fast!.next;
            }
            return slow;
        }
    }
    return null;
}
```

---

### 6. Fixed-Gap Two Pointers — *Remove Nth Node From End (LC 19)*

Give `fast` an `n`-step head start from a `dummy` node. When `fast.next == null`, `slow` sits **right before** the target node—handling removing the head cleanly with zero special cases!

```csharp
public ListNode? RemoveNthFromEnd(ListNode? head, int n)
{
    var dummy = new ListNode(0, head);
    ListNode slow = dummy, fast = dummy;

    for (int i = 0; i < n; i++)
        fast = fast.next!;

    while (fast.next != null)
    {
        slow = slow.next!;
        fast = fast.next;
    }

    slow.next = slow.next!.next;
    return dummy.next;
}
```

---

### 7. Two Sequences (Fill Backward Trick) — *Merge Sorted Array (LC 88)*

Merging `nums2` into `nums1` from the front overwrites unread values in `nums1`. Instead, place pointers at the **ends** of both arrays and fill `nums1` from right to left!

```csharp
public void Merge(int[] nums1, int m, int[] nums2, int n)
{
    int i = m - 1, j = n - 1, write = m + n - 1;
    while (j >= 0) // Once nums2 is exhausted, remaining nums1 elements are already in place
    {
        if (i >= 0 && nums1[i] > nums2[j])
            nums1[write--] = nums1[i--];
        else
            nums1[write--] = nums2[j--];
    }
}
```

---

### 8. Two Sequences (Intervals) — *Interval List Intersections (LC 986)*

Two intervals overlap iff `lo = Max(startA, startB) <= hi = Min(endA, endB)`. Always advance whichever interval **ends earlier** (it cannot overlap any later interval in the other list).

```csharp
public int[][] IntervalIntersection(int[][] firstList, int[][] secondList)
{
    var res = new List<int[]>();
    int i = 0, j = 0;

    while (i < firstList.Length && j < secondList.Length)
    {
        int lo = Math.Max(firstList[i][0], secondList[j][0]);
        int hi = Math.Min(firstList[i][1], secondList[j][1]);

        if (lo <= hi) res.Add(new[] { lo, hi });

        if (firstList[i][1] < secondList[j][1]) i++;
        else j++;
    }
    return res.ToArray();
}
```

---

## 4. Common Pitfalls to Avoid in C#

1. **`while (left < right)` vs. `while (left <= right)`:**
   Use `left < right` when you need **two distinct elements** (Two Sum, Container With Most Water). Use `left <= right` when a single middle element must still be processed (Squares of a Sorted Array, Sort Colors `mid <= high`).
2. **Sorting when original indices are required:**
   In *Two Sum (LC 1)*, sorting destroys original indices—use a `Dictionary` (`O(n)`), not Two Pointers. In *Two Sum II (LC 167)*, the array is already sorted—use Opposite Ends (`O(1)` space).
3. **Incrementing `mid` after swapping with `high` in Dutch National Flag (LC 75):**
   The element brought back from `high` has never been checked yet—only decrement `high--` and re-inspect `nums[mid]`.
4. **Skipping duplicates in the wrong place in *3Sum*:**
   Always skip duplicates *after* recording a valid triplet (`while (left < right && nums[left] == nums[left - 1]) left++;`), and check `i > 0 && nums[i] == nums[i - 1]` on the outer loop.
5. **Forgetting a `dummy` node in linked-list pointer problems:**
   Whenever the `head` node itself might be removed (like LC 19), start `slow` and `fast` at `new ListNode(0, head)` so you never need `if (head == target)` edge cases.

---

## 5. How to Practice (4-Tier LeetCode Roadmap)

| Tier | Problems | Pattern Trained |
| :--- | :--- | :--- |
| **Tier 1: Fundamentals** | **LC 125** Valid Palindrome, **LC 167** Two Sum II, **LC 283** Move Zeroes, **LC 392** Is Subsequence | Opposite Ends, Reader/Writer, Two Sequences |
| **Tier 2: Classic Mediums** | **LC 11** Container With Most Water, **LC 15** 3Sum, **LC 80** Remove Duplicates II, **LC 88** Merge Sorted Array | Greedy wall shrink, duplicate skipping, backward merge |
| **Tier 3: Lists & Partitions** | **LC 75** Sort Colors, **LC 19** Remove Nth From End, **LC 142** Linked List Cycle II, **LC 986** Interval List Intersections | 3-way partition, fixed gap, Floyd's cycle entry |
| **Tier 4: Hard Bosses** | **LC 42** Trapping Rain Water, **LC 287** Find the Duplicate Number (Floyd's on array indices!) | Invariant proofs under `O(1)` space constraints |

---

## 6. 10-Second Interview Cheat Sheet

| Clue in the Problem Statement | Pattern to Pick |
| :--- | :--- |
| "Sorted array" + "pair / triplet sum" / "palindrome" / "max water" | **Opposite Ends** (`left = 0`, `right = n - 1`) |
| "In-place", "`O(1)` extra space", "remove duplicates / move zeros" | **Fast & Slow (Reader/Writer)** |
| "Sort 3 distinct values in-place in one pass" | **3-Way Partition** (`low`, `mid`, `high`) |
| "Linked list cycle / middle / k-th from end" | **Tortoise & Hare** / **Fixed-Gap** (`dummy` head) |
| "Merge / intersect two sorted arrays or interval lists" | **Two Sequences** (`i` and `j`, or fill backward) |
| "Longest/shortest contiguous subarray" (no negatives) | **Sliding Window** (aggregate inside `[L..R]`) |
| "Contiguous subarray sum == `k`" **with negative numbers** | **Prefix Sum + HashMap** (not Two Pointers!) |

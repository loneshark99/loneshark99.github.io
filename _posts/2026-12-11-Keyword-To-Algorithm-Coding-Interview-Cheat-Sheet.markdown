---
layout: post
title: "Keyword to Algorithm: A Coding Interview Cheat Sheet"
description: "Read coding-problem signals without overfitting: 24 keyword patterns, the algorithms they suggest, the conditions that select each technique, and practice problems."
date: 2026-12-11 10:51:00 -0800
categories: [algorithms, interview-prep]
tags: [algorithms, data-structures, problem-solving, interview-prep, binary-search, dynamic-programming, graphs]
---

# Keyword to Algorithm: A Coding Interview Cheat Sheet

Coding problems rarely tell you which algorithm to use, but their wording often provides a useful starting point. **"Top K"** suggests a heap. **"Shortest path"** suggests BFS until you discover weighted edges. **"Substring"** tells you that the answer is contiguous, but not necessarily that sliding window will work.

The skill is not memorizing a keyword-to-algorithm dictionary. It is recognizing a candidate technique, then checking the **input structure, constraints, and invariant** that make it correct.

This reference covers 24 common signals, the algorithms they suggest, and the extra detail that chooses between competing approaches.

> **Use keywords to generate hypotheses, not conclusions.** Before coding, explain why your proposed technique can safely discard work, reuse a subproblem, or commit to a local choice.

---

## 1. The Quick-Reference Cheat Sheet

| Keyword or signal | Start with | What decides whether it fits? |
| --- | --- | --- |
| Top K / K-th largest / K closest | Heap; quickselect for a batch | Streaming versus a one-time selection; size of K |
| Sorted / rotated sorted / `O(log n)` | Binary search | Order or a monotonic decision rule |
| How many ways? | DP or DFS with memoization | Repeated states versus a small decision tree |
| Substring | Sliding window | A maintainable window and safe boundary movement |
| Prefix / autocomplete / starts with | Trie | Prefix queries rather than only exact lookups |
| Palindrome | Two pointers, backtracking, or DP | Verify, enumerate, count, or minimize cuts |
| Tree | DFS or BFS | Subtree/path information versus levels |
| Parentheses / nested brackets | Stack | Reverse-order matching; generation is different |
| Next greater / next smaller / warmer day | Monotonic stack | Unresolved candidates waiting for a future element |
| Subarray | Sliding window or prefix sums | Constraint monotonicity and the aggregate |
| Maximum subarray sum | Kadane's algorithm | Contiguous, unrestricted maximum sum |
| Two Sum / K Sum | Hash map or sorted two pointers | Sorting allowed? One answer or unique tuples? |
| Maximum / longest sequence | DP; sometimes greedy plus binary search | The dependency between states |
| Minimum / shortest | BFS, Dijkstra, DP, or binary search on the answer | Edges, weights, acyclic dependencies, or feasibility |
| Partition / split | Backtracking, DP, or binary search on the answer | Enumerate, count, or optimize |
| Subsequence | DP or greedy plus binary search | Pick-or-skip choices; special structure such as LIS |
| All combinations / permutations / subsets | Backtracking | The output itself must enumerate possibilities |
| Matrix | BFS/DFS, DP, or binary search | Connectivity, recurrence, or ordering |
| Jump | Greedy, DP, or BFS | Reachability, fewest jumps, counts, or restricted moves |
| Game / force a win | DP on game states | Legal moves, whose turn it is, and terminal states |
| Connected component | BFS/DFS or Union Find | Static traversal versus incremental edge additions |
| Prerequisites / build order / course | Topological sort | Directed dependencies and cycle detection |
| Transitive relationship | Graph traversal; sometimes Union Find | Direction, symmetry, and weighted relationships |
| Interval / overlap / schedule | Sort plus greedy; sometimes a heap | Merge, select, or allocate resources |

---

## 2. Search, Selection, and Counting

### "Top K" / "K-th Largest" / "K Closest"

**Heap:** Maintain the boundary of the best K items in `O(n log K)` time and `O(K)` space for `1 <= K <= n`. For the K largest values, a min-heap of size K keeps the weakest retained candidate at its root.

**Sub-signal:** Use a heap when items arrive incrementally or K is small relative to n. For a one-time batch, quickselect can find the boundary in expected `O(n)` time; sorting is useful when you also need the entire ordering. A heap's contents are not automatically a sorted result.

**Practice:** [K Closest Points to Origin](https://leetcode.com/problems/k-closest-points-to-origin/), [Kth Largest Element in an Array](https://leetcode.com/problems/kth-largest-element-in-an-array/).

### "Sorted" / "Rotated Sorted" / "In O(log n)"

**Binary search:** Eliminate half the candidates using order or a monotonic predicate. You can search indices, values, capacities, speeds, or any ordered answer space whose feasibility changes only once.

**Sub-signal:** A sorted array with constant-time indexing supports ordinary binary search. A rotated sorted array needs sorted-half or pivot reasoning; duplicates can force linear worst-case behavior. Sorted input can also suggest two pointers when the goal is a pair rather than one boundary.

**Practice:** [Binary Search](https://leetcode.com/problems/binary-search/), [Search in Rotated Sorted Array](https://leetcode.com/problems/search-in-rotated-sorted-array/).

**Related:** [The closed-interval binary-search template]({% post_url 2026-12-10-Halving-The-Problem-Space-Binary-Search-BSTs-And-Segment-Trees-In-CSharp %}).

### "How Many Ways..."

**DP or DFS with memoization:** Count completions from a state and reuse the answer whenever that same state occurs again.

**Sub-signal:** Plain DFS is reasonable for a small decision tree or when every outcome must be generated. If different paths reach the same suffix, grid cell, or remaining capacity, memoization avoids recomputing it. "Count" does not require constructing every solution.

For example, **Decode Ways** has overlapping suffix subproblems and is a natural DP problem, even though its choices can be drawn as a recursion tree.

**Practice:** [Decode Ways](https://leetcode.com/problems/decode-ways/), [Unique Paths](https://leetcode.com/problems/unique-paths/).

---

## 3. Strings, Windows, and Order

### "Substring"

**Sliding window:** A substring is contiguous, so try maintaining information about the current interval as its endpoints move.

**Sub-signal:** The window must support efficient updates and a rule that tells you when moving a boundary is safe. Longest substring without repeated characters fits; arbitrary substring questions may instead need DP, string matching, hashing, or other techniques. Contiguity alone does not prove a sliding-window solution.

**Practice:** [Longest Substring Without Repeating Characters](https://leetcode.com/problems/longest-substring-without-repeating-characters/).

### "Prefix" / "Autocomplete" / "Dictionary Lookup" / "Starts With"

**Trie:** Share common prefixes and follow one edge per character. With constant-time child access, locating a word or prefix takes `O(L)`, where L is the query length.

**Sub-signal:** A trie is especially useful for prefix queries and walking many shared prefixes. For exact word lookup alone, a hash set may be simpler. Returning autocomplete suggestions also takes time proportional to the nodes visited and output produced; it is not just the prefix-lookup cost.

**Practice:** [Implement Trie (Prefix Tree)](https://leetcode.com/problems/implement-trie-prefix-tree/).

### "Palindrome"

**Two pointers, backtracking, or DP:** Palindromes mirror around a center, but the requested output determines the algorithm.

- **Verify one string:** Compare opposite ends with two pointers.
- **Enumerate every palindromic partition:** Use backtracking; a precomputed palindrome table can speed up validity checks.
- **Minimize cuts:** Use DP over prefixes, often with a palindrome table.
- **Count palindromic substrings:** Expand around centers or use DP.

**Practice:** [Valid Palindrome](https://leetcode.com/problems/valid-palindrome/), [Palindrome Partitioning](https://leetcode.com/problems/palindrome-partitioning/), [Palindrome Partitioning II](https://leetcode.com/problems/palindrome-partitioning-ii/).

### "Parentheses" / "Nested Brackets"

**Stack:** A closing bracket must match the most recently opened unmatched bracket: last in, first out.

**Sub-signal:** For one bracket type, a balance counter can be enough. Multiple bracket types require remembering their order. Generating every valid sequence is instead a backtracking problem with constraints on open and closed counts.

**Practice:** [Valid Parentheses](https://leetcode.com/problems/valid-parentheses/), [Generate Parentheses](https://leetcode.com/problems/generate-parentheses/).

### "Next Greater" / "Next Smaller" / "Warmer Day"

**Monotonic stack:** Keep unresolved candidates in increasing or decreasing order. A new element resolves candidates that can no longer remain on the stack.

**Why it scales:** Each index is pushed and popped at most once in the standard linear scan, giving `O(n)` total stack work and `O(1)` amortized work per element.

**Practice:** [Next Greater Element II](https://leetcode.com/problems/next-greater-element-ii/), [Daily Temperatures](https://leetcode.com/problems/daily-temperatures/).

---

## 4. Arrays, Subarrays, and Subsequences

### "Subarray"

**Sliding window or prefix sums:** A subarray is contiguous, but choose the technique from the operation.

- **Fixed-length sum:** Maintain a rolling window sum, including when values are negative.
- **Variable-length interval with a monotonic constraint:** Try sliding window. For sum thresholds, nonnegative values often provide the needed monotonicity; arbitrary negatives can break it.
- **Many static range-sum queries:** Use prefix sums for `O(1)` queries after `O(n)` preprocessing.
- **Count subarrays whose sum equals a target:** Store frequencies of earlier prefix sums in a hash map. If the current prefix is S, earlier prefixes equal to `S - target` complete valid subarrays.
- **Sum divisible by K:** Match prefix remainders rather than exact prefix sums, with any required length constraint handled separately.

**Practice:** [Maximum Average Subarray I](https://leetcode.com/problems/maximum-average-subarray-i/), [Subarray Sum Equals K](https://leetcode.com/problems/subarray-sum-equals-k/), [Continuous Subarray Sum](https://leetcode.com/problems/continuous-subarray-sum/).

**Related:** [Prefix sums and their combinations]({% post_url 2026-12-08-Mastering-Prefix-Sum-In-CSharp-Patterns-And-Combinations %}).

### "Maximum Subarray Sum"

**Kadane's algorithm:** At each position, either extend the best subarray ending at the previous position or start again here.

**Sub-signal:** This is a one-state DP recurrence with a local-choice interpretation. The standard problem requires a nonempty subarray, so an all-negative array must return its largest element, not zero. Extra length constraints or circularity require adaptations.

**Practice:** [Maximum Subarray](https://leetcode.com/problems/maximum-subarray/).

### "Two Sum" / "K Sum"

**Hash map or sorted two pointers:** For ordinary unsorted Two Sum, a hash map finds complements in expected `O(n)` time without sorting. For sorted Two Sum, move two pointers to raise or lower the sum.

**Sub-signal:** For unique triplets or quadruplets, sorting plus fixed choices and a two-pointer scan is often useful. Preserve original indices if the problem requires them; sorting changes their positions.

**Practice:** [Two Sum](https://leetcode.com/problems/two-sum/), [Two Sum II](https://leetcode.com/problems/two-sum-ii-input-array-is-sorted/), [3Sum](https://leetcode.com/problems/3sum/).

**Related:** [The four two-pointer patterns]({% post_url 2026-12-09-Mastering-Two-Pointers-In-CSharp-Patterns-Templates-And-Variations %}).

### "Maximum / Longest Sequence"

**DP or DFS with memoization:** Consider whether the best answer ending at a position depends on earlier positions or a smaller state.

**Sub-signal:** "Longest" is not itself a DP proof. Longest Increasing Subsequence has an `O(n^2)` DP and an `O(n log n)` greedy-plus-binary-search solution. **Maximum inside a sliding window** is a different task: use a monotonic deque to retain candidates that are both useful and still in the window.

**Practice:** [Longest Increasing Subsequence](https://leetcode.com/problems/longest-increasing-subsequence/), [Sliding Window Maximum](https://leetcode.com/problems/sliding-window-maximum/).

### "Subsequence"

**DP or greedy plus binary search:** Subsequence elements preserve relative order but do not have to be adjacent. Pick-or-skip choices often create overlapping subproblems.

**Sub-signal:** Longest Common Subsequence naturally uses two sequence positions as its state. LIS has additional order structure that permits the faster tails-array approach. Merely checking whether one string is a subsequence of another only needs a linear two-pointer scan.

**Practice:** [Longest Common Subsequence](https://leetcode.com/problems/longest-common-subsequence/), [Is Subsequence](https://leetcode.com/problems/is-subsequence/).

---

## 5. Optimization, Enumeration, and Games

### "Minimum" / "Shortest"

**Inspect the model before choosing an algorithm:**

- **Fewest edges in an unweighted graph, or equal-cost moves:** BFS.
- **Shortest path with nonnegative edge weights:** Dijkstra.
- **Minimum cumulative cost with acyclic dependencies:** DP, such as a grid where moves only go right or down.
- **Smallest feasible capacity, speed, or threshold:** Binary search on the answer, if feasibility is monotonic.

Negative edge weights invalidate Dijkstra's usual correctness argument. A grid with unrestricted movement is not automatically a simple grid-DP problem.

**Practice:** [Shortest Path in Binary Matrix](https://leetcode.com/problems/shortest-path-in-binary-matrix/), [Network Delay Time](https://leetcode.com/problems/network-delay-time/), [Minimum Path Sum](https://leetcode.com/problems/minimum-path-sum/).

### "Partition" / "Split"

**Backtracking, DP, or binary search on the answer:** Each split point can be a recursive choice, but the objective determines how to explore those choices.

- **List every partition:** Backtracking.
- **Count partitions or minimize a cost:** DP or memoized DFS when states repeat.
- **Minimize the largest partition sum for nonnegative values:** Binary search a candidate limit, then check whether a greedy scan can stay within the allowed number of parts.

**Practice:** [Palindrome Partitioning](https://leetcode.com/problems/palindrome-partitioning/), [Split Array Largest Sum](https://leetcode.com/problems/split-array-largest-sum/).

### "All Combinations / Permutations / Subsets" / "Generate Every..."

**Backtracking:** Record a choice, recurse with the updated partial solution, and undo the choice before exploring its sibling.

**Sub-signal:** Generating every answer is output-sensitive. There are `2^n` subsets and `n!` permutations of n distinct items; no algorithm can explicitly return all of them in polynomial total time. Handle duplicate inputs deliberately to avoid duplicate outputs.

**Practice:** [Permutations](https://leetcode.com/problems/permutations/), [Subsets](https://leetcode.com/problems/subsets/).

### "Jump"

**Greedy, DP, or BFS:** Model what a jump can reach and what you must compute.

- **Reach the last index with maximum forward jump lengths:** Greedily maintain the farthest reachable index.
- **Fewest jumps in the standard Jump Game II:** A greedy frontier scan works in `O(n)` time, processing reachable ranges like BFS levels.
- **Count distinct jump sequences:** DP is a natural starting point.
- **Restricted moves, backward jumps, or forbidden positions:** Explicit graph search or richer DP may be needed.

**Important distinction:** Jump Game II asks for the **minimum number of jumps**, not the number of possible jump sequences. It is not a case where greedy inherently fails.

**Practice:** [Jump Game](https://leetcode.com/problems/jump-game/), [Jump Game II](https://leetcode.com/problems/jump-game-ii/).

### "Game" / "Can the Player Force a Win?"

**DP on game states:** Define whether the player to move can force a win. In a finite, deterministic, alternating two-player win/lose game without draws, a state is winning if at least one legal move leaves the opponent in a losing state.

**Sub-signal:** Memoize repeated states, and include whose turn it is when the state representation does not already determine it. Some games have simpler mathematical invariants; cycles, draws, hidden information, or randomness require a different model.

**Practice:** [Divisor Game](https://leetcode.com/problems/divisor-game/).

---

## 6. Trees, Graphs, and Dependencies

### "Tree"

**BFS or DFS:** Decide whether levels or subtree/path information are central.

- **Level order or minimum depth:** BFS processes nodes by distance from the root; the first leaf reached gives minimum depth.
- **Heights, subtree sums, root-to-leaf paths, or combining child results:** DFS is often natural.
- **Right-side view:** BFS can take the last node at each level; a right-first DFS recording the first node at each depth also works.

Both traversals visit `O(n)` nodes. Their auxiliary memory differs: BFS keeps a frontier proportional to maximum width, while recursive DFS keeps a stack proportional to height.

**Practice:** [Binary Tree Level Order Traversal](https://leetcode.com/problems/binary-tree-level-order-traversal/), [Maximum Depth of Binary Tree](https://leetcode.com/problems/maximum-depth-of-binary-tree/).

**Related:** [Bottom-up versus top-down tree DFS]({% post_url 2026-12-08-Mastering-Tree-DFS-In-CSharp-Bottom-Up-Vs-Top-Down %}).

### "Matrix"

**Treat cells as states:** Connectivity often becomes graph traversal; optimization may become DP; global ordering can enable binary search.

- **Flood-fill, region counting, or connected cells:** BFS or DFS.
- **Largest square built from neighboring smaller squares:** DP.
- **Rows that together form one sorted sequence:** Binary search over flattened indices.

The permitted moves and state transitions matter more than the rectangular shape of the input.

**Practice:** [Flood Fill](https://leetcode.com/problems/flood-fill/), [Number of Islands](https://leetcode.com/problems/number-of-islands/), [Maximal Square](https://leetcode.com/problems/maximal-square/).

### "Connected Component"

**BFS/DFS or Union Find:** For one static undirected graph, a traversal identifies all components in `O(V + E)` time with adjacency lists.

**Sub-signal:** Union Find is particularly useful when undirected edges are added incrementally and you repeatedly ask whether two nodes are connected. With path compression and union by rank or size, operations take amortized `O(alpha(n))`, effectively constant for practical input sizes. Ordinary Union Find does not support arbitrary edge deletions.

Directed strong connectivity requires different machinery, such as Tarjan's or Kosaraju's algorithm.

**Practice:** [Number of Provinces](https://leetcode.com/problems/number-of-provinces/), [Redundant Connection](https://leetcode.com/problems/redundant-connection/).

### "Schedule" / "Prerequisites" / "Build Order" / "Course"

**Topological sort:** Directed dependencies require an ordering in which each prerequisite comes before what depends on it.

**Sub-signal:** Kahn's algorithm repeatedly removes zero-indegree nodes; if fewer than V nodes are processed, a cycle exists. DFS can detect cycles using active/finished states and produce a topological ordering by reversing finishing order.

"Schedule" without dependencies may instead be an interval or heap problem. Topological ordering requires a directed acyclic graph.

**Practice:** [Course Schedule](https://leetcode.com/problems/course-schedule/), [Course Schedule II](https://leetcode.com/problems/course-schedule-ii/).

### "Transitive Relationship"

**Graph traversal, sometimes Union Find:** Turn items into nodes and direct relationships into edges, then check what kind of relation those edges represent.

- **A single undirected connectivity query:** BFS or DFS can answer it without preprocessing every component.
- **Many undirected equivalence/connectivity queries:** Label components once or use Union Find.
- **Directed reachability:** Follow edge directions. Ordinary Union Find loses direction and is not sufficient.
- **Ratios such as `a / b = 2`:** Store edge weights and multiply ratios along a path, or use weighted Union Find that also tracks relative values.

For **Evaluate Division**, being connected tells you that a ratio can be derived, but not what that ratio is. Plain Union Find alone does not compute it. **Word Ladder** is a graph problem too, but its objective is the shortest transformation sequence, which is why BFS fits.

**Practice:** [Evaluate Division](https://leetcode.com/problems/evaluate-division/), [Word Ladder](https://leetcode.com/problems/word-ladder/).

---

## 7. Intervals and Scheduling

### "Interval" / "Overlap" / "Schedule"

**Sort, then select the right invariant:**

- **Merge overlapping intervals:** Sort by start, then extend the current merged end.
- **Keep the maximum number of nonoverlapping intervals:** Sort by end and repeatedly choose the earliest finishing compatible interval.
- **Allocate rooms or machines:** Sort by start and track active end times in a min-heap, or use a sweep-line count.

Whether touching endpoints overlap depends on the interval convention. `[1, 2]` and `[2, 3]` overlap as closed intervals, while `[1, 2)` and `[2, 3)` do not.

**Practice:** [Merge Intervals](https://leetcode.com/problems/merge-intervals/), [Non-overlapping Intervals](https://leetcode.com/problems/non-overlapping-intervals/).

---

## 8. A 30-Second Workflow Before You Code

1. **Name the output:** One answer, a count, an optimum, or every solution?
2. **Name the structure:** Contiguous interval, subsequence, tree, graph, dependency network, or ordered answer space?
3. **Check the constraints:** Input size, negative values, duplicate keys, edge weights, and allowed mutations can eliminate otherwise plausible techniques.
4. **State the invariant or recurrence:** Why is a window boundary safe to move? Why can a heap discard an item? What makes two DP states equivalent?
5. **Estimate the cost:** Does the expected time and memory fit the input limits, including the cost of producing the output?

The goal is not to see **"substring"** and immediately write sliding window. It is to see **"substring," propose sliding window, and verify that the window has the structure your algorithm needs**. That extra reasoning step turns a keyword cheat sheet into a reliable problem-solving method.

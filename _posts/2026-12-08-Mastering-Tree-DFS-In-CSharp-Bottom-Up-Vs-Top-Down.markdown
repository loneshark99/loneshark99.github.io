---
layout: post
title: "Mastering Tree DFS in C#: Bottom-Up vs. Top-Down (And How to Know Which One to Use)"
description: "A detailed C# guide to Bottom-Up (Post-order) vs. Top-Down (Pre-order) Tree DFS—how to decide which pattern fits a problem, complete with C# templates, classic patterns (Height, Balanced Tree, Diameter, LCA, House Robber III, Good Nodes, Validate BST), and a quick-reference cheat sheet."
date: 2026-12-08 03:52:00 -0800
categories: [csharp, algorithms]
tags: [csharp, algorithms, data-structures, binary-tree, dfs, recursion, interview-prep]
---

# Mastering Tree DFS in C#: Bottom-Up vs. Top-Down (And How to Know Which One to Use)

When developers first learn binary tree algorithms, they usually memorize traversal orders as a mechanical checklist:

- **Pre-order:** Root → Left → Right
- **In-order:** Left → Root → Right
- **Post-order:** Left → Right → Root

That works for printing a tree, but it falls apart the moment you face a real problem like *Diameter of a Binary Tree*, *Lowest Common Ancestor*, or *House Robber III*.

The breakthrough happens when you stop thinking about traversal orders as **visiting order** and start thinking about them as **the direction of information flow**:

- **Bottom-Up DFS (Post-order):** Children send information **up** to their parent via **return values**.
- **Top-Down DFS (Pre-order):** Parents send information **down** to their children via **function parameters**.

Once you see tree recursion through this lens, deciding how to structure almost any DFS solution becomes systematic rather than guesswork.

---

## The Core Mental Model: Information Flow

Imagine every node in a binary tree is a manager in a company:

- In **Top-Down DFS**, the CEO (root) passes context downward: *"Here is the running total from the top so far—pass the updated total to your team."*
- In **Bottom-Up DFS**, the CEO waits for reports to bubble upward: *"Don't tell me anything until your left and right teams finish their work and hand you their numbers. Then combine them and report back to me."*

<div class="architecture-diagram" role="region" aria-label="Comparison of Top-Down Pre-order DFS pushing state down via parameters versus Bottom-Up Post-order DFS bubbling results up via return values" tabindex="0" markdown="1">

```mermaid
flowchart LR
    subgraph TD["Top-Down DFS (Pre-order: Root -> Left -> Right)"]
        direction TB
        TR["Root (process first)"] -->|"pass state param"| TL["Left Child"]
        TR -->|"pass state param"| TRR["Right Child"]
    end

    subgraph BU["Bottom-Up DFS (Post-order: Left -> Right -> Root)"]
        direction TB
        BL["Left Child"] -->|"return leftVal"| BR["Root (combine last)"]
        BRR["Right Child"] -->|"return rightVal"| BR
    end

    classDef topdown fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef bottomup fill:#dcfce7,stroke:#16a34a,color:#14532d
    class TR,TL,TRR topdown
    class BR,BL,BRR bottomup
```

</div>

### Quick Comparison

| Dimension | Bottom-Up DFS (Post-order) | Top-Down DFS (Pre-order) |
| :--- | :--- | :--- |
| **Visit order** | Left → Right → Root | Root → Left → Right |
| **Direction of data** | Child → Parent | Parent → Child |
| **How data moves** | **Return values** | **Function parameters** |
| **When a node does its work** | **After** recursing on children | **Before** recursing on children |
| **Depends on** | Subtrees below the node | Ancestors / path above the node |
| **Typical questions** | Height, subtree sum, diameter, balance, LCA, Tree DP | Root-to-leaf paths, depth, running sum, path constraints |

---

## Standard C# Node & Templates

Throughout this post, we'll use the standard binary tree node definition in C#:

```csharp
public class TreeNode
{
    public int val;
    public TreeNode? left;
    public TreeNode? right;

    public TreeNode(int val = 0, TreeNode? left = null, TreeNode? right = null)
    {
        this.val = val;
        this.left = left;
        this.right = right;
    }
}
```

### 1. The Bottom-Up (Post-order) Template

Because post-order visits **Left → Right → Root**, the parent pauses and waits for both recursive calls to return before computing its own result.

```csharp
ResultType Dfs(TreeNode? node)
{
    // 0. Base case: what an empty subtree reports back to its parent
    if (node == null)
        return baseValue; // e.g., 0, true, null, or (0, 0)

    // 1. Ask children for their results first
    var leftVal = Dfs(node.left);
    var rightVal = Dfs(node.right);

    // 2. Combine children's values with the current node and pass up
    return Combine(node.val, leftVal, rightVal);
}
```

### 2. The Top-Down (Pre-order) Template

Because pre-order visits **Root → Left → Right**, the current node processes the context it received from its parent first, then forwards updated context to its children.

```csharp
void Dfs(TreeNode? node, StateType stateFromParent)
{
    // 0. Base case
    if (node == null)
        return;

    // 1. Process current node using state from ancestors
    var nextState = UpdateState(node.val, stateFromParent);
    if (node.left == null && node.right == null)
    {
        // Optional: record answer at a leaf
    }

    // 2. Push updated state down to children
    Dfs(node.left, nextState);
    Dfs(node.right, nextState);
}
```

> **C# Tip:** Prefer **local functions** inside your public method (like `int Dfs(TreeNode? node)`) instead of private class fields for tracking global maximums or counts. Local functions capture local variables cleanly via closure and avoid stale-state bugs if the same class instance is reused across multiple calls.

---

## How to Figure Out Which One to Use

When you're staring at a new tree problem, don't guess. Run through this **3-step decision framework**.

### The "Blindfolded Node" Test

Imagine you are standing on a random node somewhere in the middle of the tree, blindfolded to everything else. Ask yourself:

1. **"Can I do my job right now if my parent hands me a note?"**
   - *Examples:* "What depth am I at?" "What is the sum of values from the root down to me?" "What is the maximum value seen on the path from the root to me?"
   - If **yes** → you need **Top-Down (Pre-order)**. Pass that note as a parameter.
2. **"Do I have to wait for my left and right children to send me reports before I can compute my answer?"**
   - *Examples:* "How tall is my subtree?" "Is my subtree balanced?" "What is the sum of all nodes beneath me?" "Did either side find target node `p` or `q`?"
   - If **yes** → you need **Bottom-Up (Post-order)**. Collect those reports as return values.
3. **"Do I need BOTH—a constraint from above AND answers from below?"**
   - *Examples:* "Is every node in my left subtree strictly less than me, and is that entire subtree itself a valid BST?"
   - If **yes** → you need a **Hybrid DFS**: pass constraints **down** as parameters, and bubble results **up** as return values.

<div class="architecture-diagram" role="region" aria-label="Decision flowchart to choose between Top-Down, Bottom-Up, Bottom-Up with local tracker, and Hybrid DFS" tabindex="0" markdown="1">

```mermaid
flowchart TD
    Q1{"Does a node need info\nfrom its ancestors / root path?"}
    Q2{"Does a node also need\nresults from its subtrees?"}
    Q3{"Can the final answer occur\nat an internal node (not root)?"}

    TD["Use Top-Down (Pre-order)\nPass state DOWN as parameters"]
    HYB["Use Hybrid DFS\nPass constraints DOWN +\nreturn results UP"]
    BU["Use Pure Bottom-Up (Post-order)\nReturn aggregated value UP"]
    BUT["Use Bottom-Up + Local Tracker\nReturn single-branch value UP;\nupdate global best with left + right"]

    Q1 -->|"Yes"| Q2
    Q1 -->|"No (subtree-only)"| Q3
    Q2 -->|"No"| TD
    Q2 -->|"Yes"| HYB
    Q3 -->|"No"| BU
    Q3 -->|"Yes (e.g., Diameter, Max Path)"| BUT

    classDef choice fill:#f3f4f6,stroke:#4b5563,color:#111827
    classDef td fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef bu fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef hyb fill:#fef3c7,stroke:#d97706,color:#78350f
    class Q1,Q2,Q3 choice
    class TD td
    class BU,BUT bu
    class HYB hyb
```

</div>

### One More Critical Check: Root Answer vs. Anywhere-in-the-Tree Answer

Sometimes a Bottom-Up problem asks for a global best path that **doesn't have to pass through the root** (like *Diameter* or *Maximum Path Sum*).

When you spot that pattern, separate two responsibilities:

- **Return value (to parent):** The best **single branch** extending down from the current node (because a valid path going up to your parent can only pick *one* child branch, not both).
- **Captured tracker (global answer):** The best **combined path** arching *through* the current node (`left + right` or `left + node.val + right`).

Keeping those two responsibilities separate is the key to almost every medium and hard Bottom-Up tree problem.

---

## Deep Dive: Classic Bottom-Up (Post-order) Patterns in C#

Almost every Bottom-Up problem is a variation of one of six core patterns. Below are all six in C#, explicitly highlighting **what children return** and **how the parent combines it**.

### 1. Tree Height / Max Depth — *Basic Aggregation*

- **What children return:** The height of their subtree (`int`).
- **How parent combines it:** `1 + Math.Max(left, right)`.

```csharp
public int MaxDepth(TreeNode? root)
{
    if (root == null) return 0;

    int leftDepth = MaxDepth(root.left);
    int rightDepth = MaxDepth(root.right);

    return 1 + Math.Max(leftDepth, rightDepth);
}
```

*Time:* `O(n)` | *Space:* `O(h)` where `h` is the tree height.

---

### 2. Subtree Sum / Size — *Accumulation*

- **What children return:** The sum (or node count) of their entire subtree.
- **How parent combines it:** `node.val + left + right` (or `1 + left + right` for size).

```csharp
public int SubtreeSum(TreeNode? root)
{
    if (root == null) return 0;

    int leftSum = SubtreeSum(root.left);
    int rightSum = SubtreeSum(root.right);

    return root.val + leftSum + rightSum;
}
```

This same pattern powers problems like *Most Frequent Subtree Sum* or *Maximum Product of Splitted Binary Tree*—you simply record each subtree's sum in a dictionary or list right before returning it.

---

### 3. Balanced Binary Tree — *Sentinel Value / Early Exit*

A naive solution calls `MaxDepth` on every node, which degrades to `O(n²)` time on a skewed tree. Bottom-Up solves it in a single `O(n)` pass by piggybacking failure onto the return value.

- **What children return:** Their height if balanced, or `-1` as a **sentinel** if any descendant is already unbalanced.
- **How parent combines it:** If either child returned `-1`, short-circuit and return `-1`. Otherwise check `Math.Abs(left - right) <= 1`.

```csharp
public bool IsBalanced(TreeNode? root)
{
    return CheckHeight(root) != -1;

    int CheckHeight(TreeNode? node)
    {
        if (node == null) return 0;

        int leftHeight = CheckHeight(node.left);
        if (leftHeight == -1) return -1; // Left subtree failed; short-circuit

        int rightHeight = CheckHeight(node.right);
        if (rightHeight == -1) return -1; // Right subtree failed; short-circuit

        if (Math.Abs(leftHeight - rightHeight) > 1)
            return -1; // Current node is unbalanced

        return 1 + Math.Max(leftHeight, rightHeight);
    }
}
```

---

### 4. Diameter of a Binary Tree — *Return One Thing, Track Another*

The diameter is the length (number of edges) of the longest path between any two nodes. That path might curve through an internal node without ever touching the root.

- **What children return:** Their max height (single longest branch going down).
- **How parent combines it:**
  1. Updates `maxDiameter` with `leftHeight + rightHeight` (the path passing *through* this node).
  2. Returns `1 + Math.Max(leftHeight, rightHeight)` to its own parent (only one branch can continue upward).

```csharp
public int DiameterOfBinaryTree(TreeNode? root)
{
    int maxDiameter = 0;

    int Height(TreeNode? node)
    {
        if (node == null) return 0;

        int leftHeight = Height(node.left);
        int rightHeight = Height(node.right);

        // Candidate answer: path bending through this node
        maxDiameter = Math.Max(maxDiameter, leftHeight + rightHeight);

        // Report to parent: longest single chain downward
        return 1 + Math.Max(leftHeight, rightHeight);
    }

    Height(root);
    return maxDiameter;
}
```

---

### 5. Lowest Common Ancestor (LCA) — *Bubble-Up Signal*

We want the deepest node that has both `p` and `q` as descendants.

- **What children return:** Node `p`, node `q`, the already-found LCA, or `null` if neither target exists in that subtree.
- **How parent combines it:**
  - If **both** `left` and `right` are non-null, one target lives on the left and one on the right—**this node is the split point (LCA)**, so return `root`.
  - Otherwise, bubble up whichever side was non-null (`left ?? right`).

```csharp
public TreeNode? LowestCommonAncestor(TreeNode? root, TreeNode p, TreeNode q)
{
    // Base case: hit empty branch, or found one of the targets
    if (root == null || root == p || root == q)
        return root;

    TreeNode? left = LowestCommonAncestor(root.left, p, q);
    TreeNode? right = LowestCommonAncestor(root.right, p, q);

    // Split point: p is in one subtree and q is in the other
    if (left != null && right != null)
        return root;

    // Bubble up whichever target/LCA was found (or null)
    return left ?? right;
}
```

---

### 6. Tree DP (House Robber III) — *Multi-State Tuple Return*

You cannot rob two directly linked nodes (parent and child). A single integer return value isn't enough for the parent to make an optimal decision, because the parent needs to know what happens *both* if it robs the child and if it skips the child.

C# **named value tuples** make Tree DP remarkably clean and readable.

- **What children return:** A tuple `(int Rob, int Skip)` representing the max money from that subtree if the child is robbed vs. skipped.
- **How parent combines it:**
  - `robThis = node.val + left.Skip + right.Skip` (if we rob this node, we *must* skip both children).
  - `skipThis = Math.Max(left.Rob, left.Skip) + Math.Max(right.Rob, right.Skip)` (if we skip this node, each child is free to pick its own best state).

```csharp
public int Rob(TreeNode? root)
{
    var (robRoot, skipRoot) = Dfs(root);
    return Math.Max(robRoot, skipRoot);

    (int Rob, int Skip) Dfs(TreeNode? node)
    {
        if (node == null) return (0, 0);

        var left = Dfs(node.left);
        var right = Dfs(node.right);

        int robThis = node.val + left.Skip + right.Skip;
        int skipThis = Math.Max(left.Rob, left.Skip)
                     + Math.Max(right.Rob, right.Skip);

        return (robThis, skipThis);
    }
}
```

---

## Seeing the Contrast: Top-Down & Hybrid in C#

To lock in the difference, let's look at where **Top-Down** shines—and how it compares side-by-side with Bottom-Up.

### Side-by-Side: Max Depth Both Ways

Notice how the exact same problem flips from **return values** to **parameters**:

```csharp
// BOTTOM-UP: children report height UP via return value
public int MaxDepthBottomUp(TreeNode? root)
{
    if (root == null) return 0;
    return 1 + Math.Max(MaxDepthBottomUp(root.left), MaxDepthBottomUp(root.right));
}

// TOP-DOWN: parent passes current depth DOWN via parameter
public int MaxDepthTopDown(TreeNode? root)
{
    int maxDepth = 0;

    void Dfs(TreeNode? node, int currentDepth)
    {
        if (node == null) return;

        maxDepth = Math.Max(maxDepth, currentDepth);
        Dfs(node.left, currentDepth + 1);
        Dfs(node.right, currentDepth + 1);
    }

    Dfs(root, 1);
    return maxDepth;
}
```

For *Max Depth*, Bottom-Up is shorter and cleaner. Now look at a problem where **Top-Down** is the natural fit.

### Pure Top-Down: Count Good Nodes in Binary Tree

A node is "good" if no node on the path from the **root down to it** has a greater value.

Apply the Blindfolded Node Test: *"Can I decide if I'm good right now if my parent hands me `maxSoFar`?"* **Yes!** That screams Top-Down.

```csharp
public int GoodNodes(TreeNode? root)
{
    int count = 0;

    void Dfs(TreeNode? node, int maxSoFar)
    {
        if (node == null) return;

        // 1. Decide at current node using ancestor state
        if (node.val >= maxSoFar)
        {
            count++;
            maxSoFar = node.val;
        }

        // 2. Forward updated state down to children
        Dfs(node.left, maxSoFar);
        Dfs(node.right, maxSoFar);
    }

    if (root != null) Dfs(root, root.val);
    return count;
}
```

### Hybrid (Top-Down + Bottom-Up): Validate Binary Search Tree

Every node must satisfy strict `(min, max)` bounds inherited from **all its ancestors** (Top-Down), AND the whole tree is only valid if **both subtrees** report back `true` (Bottom-Up).

```csharp
public bool IsValidBST(TreeNode? root)
{
    return Dfs(root, null, null);

    bool Dfs(TreeNode? node, int? min, int? max)
    {
        if (node == null) return true;

        // Top-Down: validate current node against ancestor bounds
        if ((min.HasValue && node.val <= min.Value) ||
            (max.HasValue && node.val >= max.Value))
        {
            return false;
        }

        // Push tightened bounds DOWN, bubble boolean results UP
        return Dfs(node.left, min, node.val) &&
               Dfs(node.right, node.val, max);
    }
}
```

> **C# Tip:** Using nullable `int?` instead of `int.MinValue` / `int.MaxValue` avoids subtle edge-case failures when a valid BST actually contains `int.MinValue` or `int.MaxValue` as a node value.

---

## Common Pitfalls to Avoid in C#

1. **Returning the global answer instead of the parent-usable answer.**
   In *Diameter* or *Binary Tree Maximum Path Sum*, a classic bug is returning `left + right` up to the parent. Always ask: *"If my parent attaches to me, can the path use both of my children?"* No—that would fork! Return only the single-branch value (`Math.Max(left, right)`).
2. **Sharing a mutable `List<int>` Top-Down without backtracking.**
   In C#, value types (`int`, tuples, `bool`) are copied on each recursive call, so passing `currentSum + node.val` is automatically isolated per branch. Reference types like `List<int>` (for *Path Sum II*) are **shared** across branches—remember to call `path.RemoveAt(path.Count - 1)` after recursing!
3. **Recalculating subtree values from scratch (`O(n²)` trap).**
   If you find yourself calling a helper like `GetHeight(node.left)` inside another recursive traversal over every node, stop and ask if you can merge both into a single **Bottom-Up** pass (returning a sentinel like `-1` or a value tuple).

---

## Cheat Sheet: Picking the Right Pattern in 10 Seconds

| Clue in the Problem Statement | Pattern | Data Mechanism |
| :--- | :--- | :--- |
| "Height", "size", "sum of subtree", "subtree matches..." | **Bottom-Up** | Return `int` / `bool` |
| "Balanced", "valid subtree", "abort early if invalid" | **Bottom-Up + Sentinel** | Return `-1` or `null` on failure |
| "Longest path / max sum between *any* two nodes" | **Bottom-Up + Local Tracker** | Return single branch; update `max` with both branches |
| "Lowest common ancestor", "find where two nodes meet" | **Bottom-Up Signal** | Return `TreeNode?` (`left ?? right`, or `node` if both) |
| "Cannot pick adjacent nodes", "minimum cameras", "choose state per node" | **Bottom-Up Tree DP** | Return named value tuple `(int A, int B)` |
| "Root-to-leaf path", "running sum", "depth", "ancestor value" | **Top-Down** | Pass state as method parameters |
| "Must satisfy ancestor bounds AND all descendants must be valid" | **Hybrid** | Bounds as parameters + `bool`/aggregate return value |

Next time you open a binary tree problem, resist the urge to start typing immediately. Pause for five seconds, ask **"Which way does information need to flow?"**, and let the parameters and return type write the algorithm for you.

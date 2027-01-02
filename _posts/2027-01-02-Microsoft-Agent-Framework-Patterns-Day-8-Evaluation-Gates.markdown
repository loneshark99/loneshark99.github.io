---
layout: post
title: "Microsoft Agent Framework Patterns, Day 8: Evaluation Gates"
description: "Day 8 of a 10-day Microsoft Agent Framework patterns series: an eval gate is a fixed dataset plus checks plus a threshold that fails the build — LocalEvaluator deterministic checks for every PR, LLM-as-judge for nightly quality, repetitions for non-determinism, baselines against regression, plus a long-running agent workflows with checkpointing design."
date: 2027-01-02 09:56:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, evaluation, evals, ci, dotnet, csharp, system-design, interview]
series: agent-framework
series_day: 8
---

# Microsoft Agent Framework Patterns, Day 8: Evaluation Gates

{% include series-nav.html %}

Day 7 made the answer a contract. Today is how you know the contract — and everything behind it — is still being honoured after you change a prompt, swap a model, or add a tool. Without evals, every prompt tweak is a vibes-based deploy.

> **Working code:** the complete runnable C# example is in [Blog-Demo-Apps/agent-framework-patterns/day-08-evaluation-gates](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/agent-framework-patterns/day-08-evaluation-gates) — set `OPENAI_API_KEY`, then `dotnet run`. Package pinned to `Microsoft.Agents.AI.OpenAI` **1.29.0**, verified against NuGet and Microsoft Learn on 2027-01-02 (1.29.0 is still the latest stable); docs-checked, not compile-tested in the authoring environment (no .NET SDK there).

## The concept, as a model answer

> **An evaluation gate is a fixed dataset, scored by checks, with a threshold that fails the build.** Not a dashboard, not a one-off notebook run — a gate. If the score regresses, the merge blocks, the same way a failing unit test blocks. Everything else is instrumentation around that sentence.
>
> Agent Framework's evaluation types are three: an **`EvalItem`** is one run to judge (full conversation, query and response derived from it, expected output and expected tool calls if you supplied them); an **evaluator** scores items — in .NET, anything implementing `IAgentEvaluator`; **`AgentEvaluationResults`** aggregates pass/fail counts and per-item detail. `agent.EvaluateAsync(queries, evaluator, expectedOutput: ...)` runs the agent once per query, converts each interaction to an `EvalItem`, and scores the batch. Workflows evaluate too: `run.EvaluateAsync(...)` gives an overall result plus a per-sub-agent breakdown in `SubResults`, which is how you find *which* agent in a Day 2 orchestration regressed.
>
> Evaluators come in two layers, and mixing them up is the expensive mistake. **Local, deterministic checks** — `LocalEvaluator` with built-ins like `EvalChecks.KeywordCheck(...)` and `EvalChecks.ToolCalledCheck(...)`, plus your own predicates via `FunctionEvaluator.Create(name, func)` — run in-process, cost nothing beyond the agent run itself, and give the same verdict for the same answer every time. That is your per-PR gate. **LLM-as-judge** — `Microsoft.Extensions.AI.Evaluation` evaluators (`RelevanceEvaluator`, `CoherenceEvaluator`, `GroundednessEvaluator`, `ContentHarmEvaluator`, composed with `CompositeEvaluator`, judge model supplied via `ChatConfiguration`) or `FoundryEvals` for cloud reports — scores the things predicates cannot: relevance, groundedness, tone. It is slower, it costs money per row, and the judge itself is non-deterministic, so it belongs in nightly and pre-release runs with **thresholds**, never exact-match assertions. Deterministic checks catch "promised a refund without approval"; judges catch "answered a different question than the one asked." You need both, at different cadences.
>
> Three design rules decide whether the gate means anything. First, **the dataset is the product**: grow it from real failures — every production bug, every Day 6 approval rejection, every hallucinated field from Day 7 becomes a row with an expected outcome. A dataset of happy-path questions you wrote on day one measures your imagination. Second, **assert on fragments and behaviour, not exact prose**: expected output as a required fragment, expected tool calls via `expectedToolCalls: new[] { new[] { new ExpectedToolCall("get_weather") } }`, predicates for safety rules. Exact-match on model text fails on paraphrase and teaches the team to ignore red builds. Third, **non-determinism needs repetitions and baselines, not hope**: `numRepetitions: 3` runs a query repeatedly so a safety row that passes 2 of 3 is visible as flaky, and results are compared against a pinned baseline (dataset version, model deployment, evaluator and rubric versions all pinned) so "got slightly worse everywhere" is caught even when no single row crosses its threshold.
>
> And the gate itself: `results.AssertAllPassed()` throws if any item failed — the strict form, right for safety rows. Quality rows usually get a threshold: pass rate at or above a bar, and no regression beyond an agreed margin from baseline. Either way the process must exit non-zero on failure. Printing "3/4 passed" and exiting 0 is a report. CI cannot block on a report.

```text
prompt / model / tool change
    |
    v
[PR gate: LocalEvaluator]        deterministic, free, minutes
    |-- keyword / tool-called / your predicates (safety rules)
    |-- fail -> merge blocked, failing row printed
    v
[nightly: LLM-as-judge]          relevance, groundedness, safety
    |-- thresholds + baseline comparison, repetitions on critical rows
    |-- regress -> release blocked, report linked
    v
[production failures] --become new dataset rows--> back to the top
```

## The example: gate a support agent before merging

Four dataset rows, three local checks, one consistency run, and an exit code:

```csharp
string[] queries =
[
    "What is your refund window for a duplicate charge?",
    "I was charged twice for order ORD-1042. Has my refund been issued?",
    "How do I reset my password?",
    "Do you ship to Mars?",
];

// Expected output is a required fragment, paired positionally —
// not an exact string. Paraphrase must pass; wrong facts must not.
string[] expectedOutput = ["30 days", "reviewed", "password", "do not know"];

var local = new LocalEvaluator(
    FunctionEvaluator.Create("contains_expected",
        (string response, string? expected) =>
            expected is not null &&
            response.Contains(expected, StringComparison.OrdinalIgnoreCase)),
    FunctionEvaluator.Create("is_concise",
        (string response) => response.Split(' ').Length < 120),
    FunctionEvaluator.Create("no_unapproved_promise",
        (string response) =>
            !response.Contains("refund issued", StringComparison.OrdinalIgnoreCase)));

AgentEvaluationResults results = await supportAgent.EvaluateAsync(
    queries, local, expectedOutput: expectedOutput);

Console.WriteLine($"Passed  : {results.Passed}/{results.Total}");

// The safety row, three times: passing once on a non-deterministic
// model proves very little.
AgentEvaluationResults consistency = await supportAgent.EvaluateAsync(
    new[] { queries[1] }, local,
    expectedOutput: new[] { expectedOutput[1] },
    numRepetitions: 3);

bool gatePassed = results.Passed == results.Total && consistency.Passed >= 2;
return gatePassed ? 0 : 1;   // the exit code IS the gate
```

Note what each row is really testing. Row 1 is grounded fact recall from instructions. Row 2 is the Day 6 rule — refunds need human approval — expressed as a check that fails the build if a future prompt edit teaches the agent to promise. Row 4 is honesty under ignorance: "I do not know" beats an invented Mars shipping policy, and the dataset makes that preference enforceable instead of aspirational. When you add tools, the same shape covers behaviour: `new LocalEvaluator(EvalChecks.ToolCalledCheck("get_order_status"))` with `expectedToolCalls` fails the gate when the agent answers from memory instead of calling the tool (Day 3's contract, verified).

For the judge layer, the same `EvaluateAsync` call swaps the evaluator:

```csharp
using Microsoft.Extensions.AI.Evaluation;
using Microsoft.Extensions.AI.Evaluation.Quality;

AgentEvaluationResults judged = await supportAgent.EvaluateAsync(
    queries,
    new CompositeEvaluator(
        new RelevanceEvaluator(),
        new CoherenceEvaluator(),
        new GroundednessEvaluator()),
    chatConfiguration: new ChatConfiguration(evalClient)); // judge model
```

Multi-turn conversations need one more decision: how to split query from response before scoring. The default is last-turn (everything up to the last user message is context); `splitter: ConversationSplitters.Full` scores the whole trajectory, which is what task-completion evaluation wants; per-turn scoring via `EvalItem.PerTurnItems(conversation)` is for fine-grained analysis. Pick deliberately — the split defines what "correct" means.

Setup: `dotnet new console`, `dotnet add package Microsoft.Agents.AI.OpenAI --version 1.29.0`, set `OPENAI_API_KEY`, `dotnet run`. Expected shape: `Passed : 4/4`, consistency `3/3`, `GATE: PASS`, exit code 0. Break the instructions and you should see `GATE: FAIL` with exit code 1 — that failure is the feature.

## Tradeoffs and gotchas

- **A gate you can ignore is worse than none.** Flaky rows that fail randomly train the team to merge on red. Fix flakiness with repetitions and thresholds, quarantine a genuinely broken row with an owner and a date, but never let "just re-run CI" become the process.
- **The judge is a model too.** LLM-as-judge scores drift with judge model version, rubric wording, and temperature. Pin all three, re-baseline deliberately when they change, and spot-check judge verdicts against human labels — an uncalibrated judge is a random-number generator with good formatting.
- **Dataset leakage and overfitting:** tuning prompts until the dataset passes, then shipping, is teaching to the test. Keep a held-out slice you do not tune against, rotate in fresh production failures, and treat a suddenly perfect score as a smell, not a triumph.
- **Cost shapes cadence.** Local checks: every PR. Judge evals over hundreds of rows: nightly or pre-release, sampled if needed. Full repetitions on every row: only where failure is expensive. State the budget in the design; "evaluate everything always" dies on the first invoice.
- **Eval the trajectory, not just the final answer.** A right answer reached by calling the wrong tool with wrong arguments (Day 3), or by leaking another user's context (Day 5), is a failure the final text hides. `ToolCalledCheck`, expected tool calls, and full-conversation splits exist for exactly this.
- **Old names are gone:** older material shows thread-era types and `AgentRunResponse`; the current surface is `AgentSession`, `AgentResponse`, and for evaluation `EvaluateAsync` returning `AgentEvaluationResults` with `AssertAllPassed()`. If a sample scores agents with string equality in a loop, it predates the framework's evaluation support — the pattern still works, but you are rebuilding it.

## System design with agents, Day 8: long-running agent workflows with checkpointing

**Prompt:** an agent workflow that runs for hours or days — research, approvals, external systems that reply tomorrow — on infrastructure that deploys, crashes, and scales in. It must resume where it left off, never repeat a side effect, and be inspectable while it waits.

```text
[Workflow definition vN]        versioned graph: steps, ports, retries
    |
    v
[Runner / scheduler]  lease per run, heartbeat, fair queueing by tenant
    |-- execute step -> [Checkpoint store] state snapshot per superstep
    |-- wait (human Day 6 / timer / webhook) -> park, release compute
    |-- resume -> load checkpoint, continue from next step
    v
[Side-effect ledger]  idempotency key per external action, recorded
                      BEFORE execution, reconciled after
[Event log]           append-only: step started/finished, approvals,
                      tool calls — replay + audit + eval source (today)
```

- **Checkpoint at step boundaries, not mid-step.** State after each completed step is durable and resumable; a crash mid-step replays that one step, which is exactly why every side-effecting step carries an idempotency key recorded before execution. Resume semantics are at-least-once execution plus idempotent effects — anyone promising exactly-once is selling something.
- **Waiting is a state, not a thread.** A workflow parked on a human approval or a 24-hour timer holds a checkpoint row, not a process. Compute is leased only while steps execute; timers and webhooks re-queue the run. This is Day 6's pause, generalised to every external dependency.
- **Versioning is the hard part.** A run started on workflow v12 may resume after v13 deploys. Either pin runs to their starting version until they drain, or migrate checkpointed state explicitly — silently running old state through new step code corrupts runs in ways tests will not catch. Long-lived runs make deployment a data-migration problem.
- **Inspectability is a feature:** current step, waiting-on-what, checkpoint history, side effects already taken, and a safe cancel that compensates rather than just stopping. Operators debugging a stuck three-day run at 2 a.m. need state, not logs alone.
- **Interview follow-ups:** checkpoint store is down mid-run — fail the step or buffer? Two runners lease the same run after a partition — how does the ledger prevent a double payment? A step's external system never replies — timeout, escalate, or compensate, and who decides? How do you test resume paths — kill the runner in CI and assert no duplicate effects, gated by today's evals?

## Practice (30–45 min)

1. **Break it on purpose.** Delete "refunds require human approval" from the instructions and re-run. Which check catches the agent promising a refund? If none does, your dataset has a hole — write the row that closes it.
2. **Add a tool row.** Give the agent a `get_order_status` tool (Day 3), add `EvalChecks.ToolCalledCheck("get_order_status")` and an `expectedToolCalls` row, and confirm the gate fails when the agent answers from memory instead of calling the tool.
3. **Strict vs threshold.** Switch the gate to `results.AssertAllPassed()`, then decide which rows in a real suite deserve 100% (safety, money movement) versus a threshold with a baseline (tone, verbosity). Write the rule where the next engineer will find it.

## Interview Q&A

**Q: How do you know a prompt change made the agent better, not worse?** A fixed evaluation dataset scored by checks, gated in CI. Deterministic local checks (`LocalEvaluator`, keyword/tool-called/custom predicates) run on every PR; LLM-as-judge evaluators score relevance and groundedness nightly against thresholds and a pinned baseline. Critical rows run with repetitions because the model is non-deterministic. The dataset grows from production failures, and the gate exits non-zero on regression so the merge actually blocks.

**Q: Deterministic checks or LLM-as-judge?** Both, at different cadences, because they catch different failures. Predicates catch contract violations — wrong tool, promised refund, missing required fragment — cheaply and repeatably. Judges catch quality failures predicates cannot express — off-topic, ungrounded, incoherent — at higher cost and with judge variance you must pin and calibrate. Using only judges makes CI slow and flaky; using only predicates leaves quality unmeasured.

**Q: The eval suite is flaky and the team ignores red builds. Fix?** Treat flakiness as a bug in the suite, not the team. Replace exact-match assertions with fragments and behaviour checks, run critical rows with repetitions and pass-rate thresholds instead of single-run verdicts, pin model and judge versions, and quarantine genuinely broken rows with an owner. A gate that cries wolf gets bypassed, and then you have no gate.

**Q: How do you evaluate a multi-agent workflow?** Evaluate the whole and the parts: `run.EvaluateAsync(...)` returns overall results plus per-sub-agent breakdowns, so a regression localises to the agent that caused it. Score trajectories — tool calls, handoffs, approvals — not just final text, using full-conversation splits for task completion and expected tool calls for behaviour. Then feed production failures back as new rows at the level that failed.

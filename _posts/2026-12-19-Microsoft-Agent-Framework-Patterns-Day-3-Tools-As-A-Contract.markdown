---
layout: post
title: "Microsoft Agent Framework Patterns, Day 3: Tools as a Contract"
description: "Day 3 of a 10-day Microsoft Agent Framework patterns series: a tool is a contract the model reads — name, descriptions, typed schema, validation, idempotency, approval for writes — with a runnable C#/.NET refund example, an agent observability/eval platform design, and today's practice exercise."
date: 2026-12-19 09:56:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, tools, function-calling, dotnet, csharp, system-design, interview]
series: agent-framework
series_day: 3
---

# Microsoft Agent Framework Patterns, Day 3: Tools as a Contract

{% include series-nav.html %}

Day 1 was one agent vs a workflow. Day 2 was an orchestrator delegating to three specialists. Today's pattern is underneath both: **the tools**. Specialists are only as trustworthy as the tools and descriptions underneath them.

> **Working code:** the complete runnable C# example is in [Blog-Demo-Apps/agent-framework-patterns/day-03-tools-as-a-contract](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/agent-framework-patterns/day-03-tools-as-a-contract) — clone, set `OPENAI_API_KEY`, `dotnet run`. Packages pinned to `Microsoft.Agents.AI.OpenAI` **1.29.0**, verified against NuGet and Microsoft Learn on 2026-12-19; docs-checked, not compile-tested in the authoring environment (no .NET SDK there).

## The concept, as a model answer

> A tool is not a method you expose. It is a **contract the model reads**: a name, a description, a typed parameter schema, a return shape, and an error behaviour. The model never sees your C# — it decides *whether* to call, *what* to pass, and *what the result means* purely from that contract. So tool design is API design for a caller that is probabilistic, reads only the docs you ship in the schema, and will confidently fill any gap you leave.
>
> That gives four rules. **Make invalid calls hard to express**: narrow types, bounded amounts, enumerated reasons — not a free-text `string action` the model can invent values for. **Validate in code, return errors as data**: a structured `error:` result the model can recover from beats an exception that kills the run, and beats silently doing the wrong thing. **Split reads from writes**: read tools run freely; write tools — money, deletes, sends — require approval of the exact call, and take an idempotency key because the model or a retry may call twice. **Least privilege**: the tool you don't give is the mistake the agent cannot make.

```text
What you wrote            What the model actually sees
--------------            ----------------------------
C# method body      -->   name + [Description] text
parameter types     -->   JSON schema (types, required, descriptions)
return value        -->   a string/object it must interpret
exceptions          -->   (ideally) an error result it can act on
your intentions     -->   nothing, unless the contract says so
```

In Microsoft Agent Framework terms: `AIFunctionFactory.Create(method)` (from Microsoft.Extensions.AI) turns a C# method into an `AIFunction`, reading the method name, `[Description]` attributes on the method and its parameters, and the parameter types to build the schema. You pass tools to `AsAIAgent(..., tools: [...])`. Wrapping a tool in `ApprovalRequiredAIFunction` marks it approval-required: the run then returns a `ToolApprovalRequestContent` (its `ToolCall` holds the exact name and arguments) instead of executing, and you answer with `request.CreateResponse(approved)` in the **same `AgentSession`**, checking after every run until no approval requests remain.

## The example: a refund, done as a contract

One support agent, two tools. `GetPaymentStatus` is read-only and runs freely. `IssueRefund` moves money, so it is approval-gated. Notice where each guardrail lives:

| Guardrail | Where it lives | Why there |
|---|---|---|
| "Only refund after confirming a capture" | Tool description + agent instructions | Guidance — the model usually follows it |
| Amount ≤ captured, reason in a fixed set | **Validation code inside the tool**, returning `error:` strings | Enforcement — true even when the model misbehaves |
| No double refund on retry | **Idempotency key** parameter + processed-key set | The model *will* eventually call twice |
| Human sees exact name + arguments first | `ApprovalRequiredAIFunction` wrapper | Writes get a gate; reads don't pay the latency |
| No cancel/delete capability at all | Tool simply not registered | Least privilege beats instructions saying "never delete" |

The description is doing real work, too. Compare:

```csharp
// Weak contract: the model must guess form, units, and failure behaviour.
[Description("Refund an order.")]
static string Refund(string id, decimal amt) => ...

// Contract: form, bounds, precondition, return and error semantics stated.
[Description("Issue a refund for a captured payment. Only call after " +
    "GetPaymentStatus confirms a capture exists. Amount must not exceed " +
    "the captured amount. Returns a refund id on success, or an " +
    "'error:' string explaining why it was refused.")]
string IssueRefund(
    [Description("Order id, e.g. 'ORD-1042'.")] string orderId,
    [Description("Refund amount in EUR. Must be > 0 and <= captured amount.")] decimal amountEur,
    [Description("Exactly one of: 'duplicate_capture', 'damaged_item', 'never_arrived', 'goodwill'.")] string reason,
    [Description("Idempotency key: reuse the same key when retrying the same refund.")] string idempotencyKey)
```

And the approval loop — the part people forget is *loop*: check after every run, because approving one call can lead the model to request another.

```csharp
AIAgent agent = chatClient.AsAIAgent(
    instructions: "You are a support agent. Ground every claim in a tool result...",
    name: "support-agent",
    tools:
    [
        AIFunctionFactory.Create(GetPaymentStatus),
        new ApprovalRequiredAIFunction(AIFunctionFactory.Create(IssueRefund)),
    ]);

AgentSession session = await agent.CreateSessionAsync();
AgentResponse response = await agent.RunAsync(
    "Hi, order ORD-1042 arrived damaged. Please refund me the full EUR 89.", session);

while (true)
{
    var approvalRequests = response.Messages
        .SelectMany(m => m.Contents)
        .OfType<ToolApprovalRequestContent>()
        .ToList();
    if (approvalRequests.Count == 0) break;

    var answers = new List<AIContent>();
    foreach (ToolApprovalRequestContent request in approvalRequests)
    {
        var call = (FunctionCallContent)request.ToolCall;
        Console.WriteLine($"Approval required: {call.Name}");   // + arguments
        bool approved = /* ask the human about this exact call */;
        answers.Add(request.CreateResponse(approved));
    }
    response = await agent.RunAsync(new ChatMessage(ChatRole.User, answers), session);
}
```

Setup: .NET SDK 8+, `OPENAI_API_KEY` set (`OPENAI_MODEL` / `OPENAI_BASE_URL` optional), then `dotnet run` in the example folder. Expected shape: the agent checks payment status, stops with `Approval required: IssueRefund` plus the exact arguments, and only after you answer `y` does the tool execute and the agent confirm refund `RF-7781`. Answer `N` and nothing executes — watch whether the agent honestly says so. (Wording varies by model; the approval stop and the argument list are the deterministic parts.)

## Tradeoffs and gotchas

- **Descriptions are prompt, and prompt is not enforcement.** Anything that *must* hold — bounds, permissions, idempotency — belongs in code. Descriptions only change probabilities.
- **Too many tools is its own failure mode.** Every tool description is tokens on every call and one more way to pick wrong. Prefer few, orthogonal tools; split agents (Day 2) when tool sets stop being same-trust.
- **Return shape is part of the contract.** If `not_found` and a real status look alike, the model will blur them. Distinct, labelled results (`error:`, `not_found:`, `already_processed:`) are cheap grounding.
- **Approval fatigue is real.** Gate writes and irreversible actions, not reads — a human rubber-stamping everything is worse than a narrow, honest gate. (Day 6 goes deeper on human-in-the-loop checkpointing.)
- **Approval binds to the session.** The response must go back in the same `AgentSession` that recorded the pending request; a fresh session has nothing to approve.
- **Idempotency keys only work if reused.** If the model invents a fresh key on retry, your set won't save you — for real money, derive the key server-side from (order, amount, reason) or enforce uniqueness in the system of record.

## System design of the day: agent observability / eval platform

**Prompt:** design the platform that tells you whether your agents are actually working — across many agents, prompts, tools, and model versions — and stops regressions before users find them.

```text
[Agents in prod] --traces--> [Ingest: run/session/tool-call spans]
                                   |
                    +--------------+----------------+
                    v              v                v
              [Trace store]  [Metrics: cost,   [Eval runner:
              (replayable     latency, tool     golden tasks,
               inputs)        error rate]       LLM-judge + asserts]
                    |              |                |
                    +------> [Dashboards/alerts] <--+
                                   |
                          [CI gate: block deploy
                           on eval regression]
```

- **Trace first, metrics second.** Capture per run: instructions version, model, every tool call with arguments and result, approvals, tokens, latency. Without replayable traces, every incident is an anecdote. Redact PII at ingest; traces are a new data store with its own retention policy.
- **Two eval kinds, don't conflate them.** Deterministic asserts for contract behaviour (tool called with valid args, approval requested before write, idempotency held) — cheap, exact, run on every commit. LLM-judge / golden-task scoring for answer quality — sampled, calibrated against human labels, never the only gate.
- **Tool-call evals are the underrated layer.** Most agent regressions are wrong tool, wrong arguments, or ignored `error:` results — all checkable without judging prose.
- **Version everything the trace references**: prompt, tool schema, model. A score drop is only actionable if you can name what changed.
- **Cost is a first-class metric** per agent/task, with budgets and alerts — an agent loop gone wrong is a billing incident.

Interview follow-ups to expect: How do you eval a non-deterministic system in CI without flaky gates? (Multiple runs, pass-rate thresholds, deterministic asserts separate from judged quality.) What do you do when the judge and humans disagree? (Judge is a proxy; recalibrate, keep human-labelled set.) How do you catch a tool-schema change breaking callers? (Contract tests + recorded tool-call replays.)

## Practice exercise (30–45 min)

1. **Break the contract.** In the example, delete the `[Description]` attributes and rename parameters to `a`, `b`, `c`, `d`. Run three times; list the mistakes the model now makes. That list is exactly what descriptions buy you.
2. **Ungated write.** Add a `CancelOrder` tool *without* approval, ask something ambiguous ("just sort out ORD-1042"), observe — then wrap it in `ApprovalRequiredAIFunction` and repeat.
3. **Retry attack.** After a successful refund, tell the agent "make sure it went through, try again." Verify no second refund happens, and note what breaks if the model invents a new idempotency key. Fix it server-side.

Check both tracks off in the tracker when done: the pattern practice and the observability/eval design prompt.

## Interview Q&A

**Q: How do you stop an agent from calling a dangerous tool wrongly?**
Layered: don't register tools it doesn't need (least privilege); narrow typed parameters so invalid calls are hard to express; validate in code and return recoverable errors; require human approval of the exact call for writes/irreversible actions; idempotency keys so retries are safe. Instructions and descriptions shift probabilities — only code enforces.

**Q: Tool description vs system prompt — where does guidance go?**
Tool-specific guidance (when to call, argument form, return meaning) goes in the tool's description, because it travels with the tool and is present exactly when the model is choosing. Cross-tool policy ("ground every claim", "never promise refunds") goes in agent instructions.

**Q: A tool call fails. Exception or error result?**
Error result, structured and labelled, with guidance the model can act on ("ask for the order id; do not guess"). Exceptions kill the run and teach the model nothing; silent wrong success is worst of all.

**Q: How do you test tools?**
Contract tests on the tool itself (validation, idempotency, error shapes), recorded tool-call replays against schema changes, and evals asserting the agent picks the right tool with valid arguments — separate from judging final-answer quality.

Tomorrow, Day 4: the middleware pipeline — where cross-cutting concerns like logging, approval, and telemetry wrap every run without polluting the agent.

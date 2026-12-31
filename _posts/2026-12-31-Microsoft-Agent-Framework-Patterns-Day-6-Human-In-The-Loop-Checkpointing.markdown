---
layout: post
title: "Microsoft Agent Framework Patterns, Day 6: Human-in-the-Loop Checkpointing"
description: "Day 6 of a 10-day Microsoft Agent Framework patterns series: a human wait is not a thread wait — RequestPort pauses a workflow, CheckpointManager persists it to disk, the process exits, and a later process resumes for the approval — plus ApprovalRequiredAIFunction tool approval, idempotent execute steps, and an agent gateway / rate limiting / cost control design."
date: 2026-12-31 09:56:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, human-in-the-loop, checkpointing, workflows, dotnet, csharp, system-design, interview]
series: agent-framework
series_day: 6
---

# Microsoft Agent Framework Patterns, Day 6: Human-in-the-Loop Checkpointing

{% include series-nav.html %}

Day 5 was what the agent remembers. Today is what happens when the agent must *stop* — a payment, a delete, a deploy — and wait for a human who may answer in minutes, hours, or days.

> **Working code:** the complete runnable C# example is in [Blog-Demo-Apps/agent-framework-patterns/day-06-human-in-the-loop-checkpointing](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/agent-framework-patterns/day-06-human-in-the-loop-checkpointing) — no API key needed: `dotnet run -- start` pauses and exits, `dotnet run -- resume approve` finishes in a new process. Package pinned to `Microsoft.Agents.AI.Workflows` **1.29.0**, verified against NuGet and Microsoft Learn on 2026-12-31 (1.29.0 is still the latest stable); docs-checked, not compile-tested in the authoring environment (no .NET SDK there).

## The concept, as a model answer

> **A human wait is not a thread wait.** You never block a thread, a request, or a process on an approval. The workflow reaches the approval point, **checkpoints its full state to durable storage, emits a request-for-approval event, and stops executing.** When the human responds — approve, reject, or edit — you load the checkpoint, inject the response, and resume from exactly that point. A deploy or crash while waiting is a non-event, because nothing about the wait lives in memory.
>
> In Agent Framework there are two approval surfaces, and naming both is the interview tell. **Inside an agent**, a sensitive tool is wrapped in `ApprovalRequiredAIFunction`: instead of executing, the run surfaces a `ToolApprovalRequestContent` carrying the exact tool name and arguments, and the caller answers with `requestContent.CreateResponse(true/false)` in a new run on the same `AgentSession`. **Inside a workflow**, you put a `RequestPort.Create<TRequest, TResponse>("port-id")` in the graph: execution pauses there, the host sees a `RequestInfoEvent`, and answers with `await run.SendResponseAsync(evt.Request.CreateResponse(decision))`. Tool approval gates a *tool call the model chose*; a request port gates a *step your graph chose*. Same pause/resume shape, different owner of the decision.
>
> Checkpointing is what makes the pause durable. Pass a `CheckpointManager` when the run starts — `CheckpointManager.CreateInMemory()` for dev, `CheckpointManager.CreateJson(new FileSystemJsonCheckpointStore(dir))` (`Microsoft.Agents.AI.Workflows.Checkpointing`) for disk, a Cosmos DB store for production — and the framework writes a checkpoint at every super-step boundary, surfaced on `SuperStepCompletedEvent.CompletionInfo.Checkpoint`. Resume with `InProcessExecution.ResumeStreamingAsync(workflow, checkpoint, checkpointManager)`. The resumed workflow must have the **same structure and executor identities** as the one that checkpointed: executor and port ids are a persisted schema, not labels you rename casually.
>
> And the execute step after approval must be **idempotent**. Resume can re-run a step whose side effect already happened (crash between execute and the next checkpoint), and humans double-click. Key the side effect — invoice id, payment id, operation id — check before acting, and make the second run a no-op. Checkpoints restore workflow state; they do not undo side effects in the outside world.

```text
Process 1:  prepare-payment -> [RequestPort: payment-approval] -> execute-payment
                                    |
                                    v  RequestInfoEvent (exact payee/amount/invoice)
                              checkpoint -> disk, run status PendingRequests
                              process EXITS. No thread is parked.

   ... minutes to days pass; deploys and restarts are irrelevant ...

Process 2:  ResumeStreamingAsync(same graph, latest checkpoint)
                                    |
                                    v  pending request re-emitted
                              human approves/rejects
                              SendResponseAsync(CreateResponse(decision))
                                    |
                                    v
                              execute-payment (idempotent, keyed by invoice id)
```

## The example: pay a vendor, but only with a human

The runnable example prepares a $12,450 vendor payment, pauses at the port, and exits. Note `blockOnPendingRequest: false` on the start run — that is what lets the event stream end while the workflow is only waiting, instead of holding the process open.

```csharp
RequestPort approvalPort =
    RequestPort.Create<PaymentRequest, ApprovalDecision>("payment-approval");

Workflow workflow = new WorkflowBuilder(prepare)
    .AddEdge(prepare, approvalPort)
    .AddEdge(approvalPort, execute)
    .WithOutputFrom(execute)
    .Build();

using FileSystemJsonCheckpointStore store = new(Directory.CreateDirectory(checkpointDir));
CheckpointManager checkpoints = CheckpointManager.CreateJson(store);

// Process 1: start, hit the port, checkpoint, exit.
StreamingRun run = await InProcessExecution.RunStreamingAsync(
    workflow, "INV-2042", checkpoints, SessionId);
await foreach (WorkflowEvent evt in run.WatchStreamAsync(blockOnPendingRequest: false))
{
    if (evt is RequestInfoEvent request &&
        request.Request.TryGetDataAs(out PaymentRequest? payment))
    {
        // Show the human EXACTLY what will execute: payee, amount, invoice.
        Console.WriteLine($"[approval needed] PAY {payment!.Payee} ${payment.AmountUsd:N2} ...");
    }
}
// run.GetStatusAsync() == RunStatus.PendingRequests; process exits here.

// Process 2 (later, maybe another machine): resume and answer.
CheckpointInfo latest = (await checkpoints.GetLatestCheckpointAsync(SessionId))!;
StreamingRun resumed = await InProcessExecution.ResumeStreamingAsync(workflow, latest, checkpoints);
// ... on the re-emitted RequestInfoEvent:
await resumed.SendResponseAsync(request.Request.CreateResponse(decision));
```

The decision echoes the invoice id back, so the execute step acts on *what was approved*, not on fresh input supplied at resume time. The ledger write checks for the invoice id first — approving twice pays once.

The agent-side variant, for when the model chooses the sensitive call (Day 3's refund tool, generalised):

```csharp
AIFunction payVendor = AIFunctionFactory.Create(PayVendor);
AITool approvalRequired = new ApprovalRequiredAIFunction(payVendor);
AIAgent agent = chatClient.AsAIAgent(tools: [approvalRequired]);

AgentSession session = await agent.CreateSessionAsync();
AgentResponse response = await agent.RunAsync("Pay invoice INV-2042", session);
// If the model called the tool, response.Messages contains a
// ToolApprovalRequestContent with the exact arguments. Nothing ran yet.
var approval = response.Messages
    .SelectMany(m => m.Contents).OfType<ToolApprovalRequestContent>().First();
var answer = new ChatMessage(ChatRole.User, [approval.CreateResponse(true)]);
response = await agent.RunAsync(answer, session); // now the tool executes
```

## Tradeoffs and gotchas

- **Approve the exact action, not a vibe.** The request must carry the concrete target and arguments (payee, amount, invoice, reason). "Approve payment?" trains humans to rubber-stamp; approving *this* $12,450 to *this* payee is a real control. Approval fatigue is a design bug: gate by risk and amount, auto-approve the routine, and never make the human re-type what the system already knows.
- **Ids are schema.** Executor ids, port ids, and the request/response record shapes are baked into checkpoints. Renaming one orphans every in-flight approval. Version the graph, drain or migrate old checkpoints, and treat a rename like a database migration.
- **Expiry and escalation are part of the pattern.** An approval that sits for a week is stale data (amounts, prices, and permissions change). Stamp `RequestedAtUtc`, expire or re-request after a deadline, escalate to a backup approver, and record who approved what, when — the checkpoint plus decision is your audit trail; retain it per policy instead of deleting it like the demo does.
- **Who may approve is your code, not the framework's.** The framework pauses and resumes; authentication, authorisation (the requester must not approve their own payment), and notification (email/Teams/queue) are the host's job. Check approver identity at resume time, not just at request time.
- **Checkpoint store choice is a durability choice.** In-memory checkpoints die with the process — fine for tests, useless for a human wait. File store survives restarts on one machine; a shared store (Cosmos DB) is what lets any instance resume any approval. Also note the durable-hosting packages exist for exactly this shape; flag prerelease/RC status before adopting one.
- **Old names are gone:** older material mentions a `RequestInfoExecutor` type; the current API is `RequestPort.Create<TRequest, TResponse>(...)` with `RequestInfoEvent` / `SendResponseAsync`. If a sample shows the old name, it predates the current release — do not copy it.

## System design with agents, Day 6: agent gateway / rate limiting / cost control

**Prompt:** design the gateway every agent run in a company passes through — many teams, many models, one bill, and a finance team asking why Tuesday cost 40x Monday.

```text
[Callers]  apps / agents / workflows (authenticated: team, app, user)
     |
     v
[Gateway]  authN/Z -> quota check (requests, tokens, $ per team/app/user)
           -> rate limit (token bucket per tenant + global provider cap)
           -> model routing (cheap default, escalate on task/risk)
           -> budget guardrails (per-run max steps/tokens, kill switch)
     |
     v
[Providers] model APIs (per-provider concurrency + circuit breaker)
     |
     +--> [Metering] every run: tokens in/out, model, team, latency,
                     tool calls, approval waits -> cost attribution
     +--> [Alerts] burn-rate anomaly, quota at 80/100%, runaway loop
```

- **Limit on cost, not just requests.** One agent run is not one call: a loop with tools can burn 100x a chat turn. Quotas must count tokens and dollars, enforced *during* the run (per-run step/token ceiling), not only at admission — otherwise the runaway finishes before the bill arrives.
- **Two limiters, two jobs:** per-tenant token buckets for fairness, and a global concurrency cap per provider so one team's burst does not trip the provider limit for everyone. Shed load with clear errors and retry-after, never silent queueing that turns into timeouts.
- **Routing is cost control:** default to the cheapest model that passes evals for the task class, escalate on complexity or risk, cache where semantics allow (exact-match prompt cache, not fuzzy answers). Every routing change is an eval-gated change (Day 8), not a config tweak.
- **Attribution before optimisation:** tag every run with team/app/user/task at the gateway, because provider bills will never tell you which agent looped. The first deliverable is a per-team daily cost report; the second is the alert when it moves.
- **Interview follow-ups:** hard stop vs degrade-to-cheap-model at quota? How do you price a run whose cost is unknown until it ends? Where does the gateway sit relative to tool execution and approvals (Day 6's pause must not hold gateway quota)? Multi-region provider failover without double-billing?

## Practice (30–45 min)

1. **Kill it while waiting:** `dotnet run -- start`, then restart anything you like — the approval is on disk, not in memory. Resume and approve. Then rename the `payment-approval` port id, try resuming an old checkpoint, and write one sentence on why ids are a persisted schema.
2. **Double-approve:** arrange for `execute-payment` to run twice for the same invoice (saved checkpoint copy, or a second resume). The ledger check must make run two a no-op. What is the idempotency key, and where would it live in a real payments system?
3. **Expiry:** add `RequestedAtUtc` to `PaymentRequest` and auto-reject approvals older than 7 days on resume. Who gets notified, and should expiry be a rejection or a fresh re-request with current data?

Setup: `dotnet new console`, `dotnet add package Microsoft.Agents.AI.Workflows --version 1.29.0`, no API key, `dotnet run -- start` then `dotnet run -- resume approve`. Expected shape: start pauses with status `PendingRequests` and exits; resume re-emits the approval request, pays once, and prints the output.

## Interview Q&A

**Q: An agent needs human approval before a destructive step. How do you pause, persist, and resume — and what if the process restarts while waiting?** A human wait is not a thread wait. Gate the step (`ApprovalRequiredAIFunction` for a model-chosen tool call, `RequestPort` for a graph step), checkpoint workflow state to durable storage via `CheckpointManager`, emit the approval request with the exact action, and stop executing. On the human's answer, load the checkpoint, inject the response with `SendResponseAsync`, and resume. Restart while waiting changes nothing — the wait lives in the checkpoint store, not in memory.

**Q: Tool approval vs request port — when each?** Tool approval when the *model* decides to call a sensitive tool and you approve the exact arguments it chose. Request port when *your workflow graph* reaches a step that needs external input (approval, a form, a callback from another system). Orchestrations surface tool approval through the same `RequestInfoEvent` stream, so the host handles both in one loop.

**Q: What breaks when you resume a checkpoint after deploying new code?** Anything that changed identity or shape: renamed executor/port ids, changed request/response records, restructured graph. The checkpoint only fits the graph that wrote it. Version ids deliberately, drain in-flight approvals before breaking changes, and make execute steps idempotent so a resume that replays a step cannot double-act.

**Q: How do you stop approvals becoming rubber stamps?** Show the exact action and its blast radius, gate by risk/amount so humans only see decisions that matter, forbid self-approval, expire stale requests, and audit who approved what. If approvers approve 100% in two seconds, the control is theatre — fix the signal, not the human.

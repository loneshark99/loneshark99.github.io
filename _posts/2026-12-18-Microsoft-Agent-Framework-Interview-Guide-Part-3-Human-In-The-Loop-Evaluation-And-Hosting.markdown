---
layout: post
title: "Microsoft Agent Framework Interview Guide, Part 3: Human-in-the-Loop, Checkpointing, Evaluation, and Hosting"
description: "Interview-ready model answers on pausing for human approval with checkpointing and restart recovery, evaluating agents and catching prompt/model regressions, plus observability, security, and hosting/deployment for Microsoft Agent Framework."
date: 2026-12-18 17:42:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, human-in-the-loop, checkpointing, evaluation, observability, opentelemetry, hosting, interview]
---

# Microsoft Agent Framework Interview Guide, Part 3: Human-in-the-Loop, Evaluation, and Hosting

> **Updated 2026-12-18 for the latest APIs:** all C# names in this post were re-verified against **Microsoft.Agents.AI 1.29.0** and current Microsoft Learn docs. The preview-era `AgentThread` / `GetNewThread()` / `CreateAIAgent(...)` names are gone: the current API is `AgentSession`, created with `await agent.CreateSessionAsync()`, serialized with `agent.SerializeSessionAsync(session)` / `agent.DeserializeSessionAsync(json)`, and agents are created with `AsAIAgent(...)`. If you see "thread" in older posts or docs, it means what is now called a session.

Final part of my Microsoft Agent Framework interview guide. [Part 1](https://loneshark99.github.io/ai/system-design/2026/12/19/Microsoft-Agent-Framework-Interview-Guide-Part-1-Agents-Workflows-And-Tools.html): agents vs workflows, when to split, tools, MCP. [Part 2](https://loneshark99.github.io/ai/system-design/2026/12/19/Microsoft-Agent-Framework-Interview-Guide-Part-2-State-Memory-And-Middleware.html): sessions, memory, middleware ordering.

This part answers the last two of the five practiced questions:

4. An agent in a workflow needs human approval before a destructive step. How do you pause, persist, and resume — and what happens if the process restarts while waiting?
5. How do you evaluate an agent before shipping, and catch regressions when you change a prompt or swap a model?

Plus the production topics that surround them: observability, security, and hosting.

## Model answer 4: human approval, pause/persist/resume, and restart

**Question:** *An agent in a workflow needs human approval before a destructive step. How do you pause, persist, and resume that — and what happens if the process restarts while you're waiting?*

**Model answer:**

The core principle: **a human wait is not a thread wait.** Approval might take minutes or days. You never block a thread, a request, or a process on it. Instead, the workflow reaches the approval point, **checkpoints its full state to durable storage, emits a request-for-approval event, and stops executing.** When the human responds — approve, reject, or edit — you load the checkpoint, inject the response, and resume execution from exactly that point.

Concretely, in Agent Framework terms:

1. **Mark the step.** Sensitive tools are wrapped in `ApprovalRequiredAIFunction`, or a workflow explicitly requests external input through a request port in the graph — current API: `RequestPort.Create<TRequest, TResponse>("PortId")`, wired with `WorkflowBuilder.AddEdge`. (Older material mentions `RequestInfoExecutor`; that is not a current .NET type.) When the workflow reaches the port it emits a `RequestInfoEvent`; the host answers with `await run.SendResponseAsync(evt.Request.CreateResponse(answer))`. For tool approval inside an orchestration the same event carries a `ToolApprovalRequestContent` (`evt.Request.TryGetDataAs(out ToolApprovalRequestContent? approval)`). When execution reaches it, instead of running the tool, the framework surfaces a pending approval request containing the exact tool name and arguments — the human approves precisely what will execute (see middleware ordering in Part 2: approval is innermost, seeing final arguments).
2. **Checkpoint.** Checkpointing is enabled by passing a `CheckpointManager` when the run starts — `CheckpointManager.CreateInMemory()` for dev, or durable `CheckpointManager.CreateJson(new FileSystemJsonCheckpointStore(new DirectoryInfo("./checkpoints")))` (`Microsoft.Agents.AI.Workflows.Checkpointing`; Cosmos DB store also available) — via `InProcessExecution.RunStreamingAsync(workflow, input, checkpointManager)`. Resume/rollback uses `run.RestoreCheckpointAsync(checkpoint)`. With that in place, the workflow's state — executor states, messages in flight, session/conversation state, position in the graph — is serialized to a checkpoint store (in-memory for dev; durable storage such as a database/blob store in production). Each checkpoint is identified so a specific run can be resumed, and checkpoints are taken at superstep boundaries so the saved state is always consistent, never half-way through a node's execution.
3. **Notify and wait — outside the process.** Your application sends the approval request wherever humans live (UI, Teams, email, ticket) with a correlation ID. The workflow process can now exit, scale to zero, or be redeployed. Nothing is held in memory.
4. **Resume.** On the human's decision, the host loads the checkpoint by ID, delivers the response as the pending request's answer, and execution continues: approved → the tool executes with the approved arguments; rejected → the rejection is fed back to the agent/workflow as an outcome it must handle (explain, choose an alternative, or terminate cleanly — design this path explicitly; "user said no" is a normal result, not an exception); edited → execute with the human's modified arguments, and log the edit.
5. **Restart while waiting is a non-event** — and that is the point of the design. Because state lives in the checkpoint store, not in process memory, a restart, crash, or redeploy during the wait loses nothing. Any instance can resume the run. The same mechanism covers crash recovery mid-workflow: resume from the last checkpoint rather than restarting a long, expensive, partially-completed process from zero.

**The gotchas that make this a senior-level answer:**

- **Idempotency on resume.** If the process crashes *after* executing the approved destructive tool but *before* checkpointing that fact, resume may re-execute it. Destructive tools need idempotency keys, and the approval record should be consumed atomically (an approval can be used once — replaying an old approval must not re-authorize a second execution).
- **Approval expiry and staleness.** An approval granted three days later acts on a world that may have changed (price moved, record already deleted, permissions revoked). Set approval TTLs, and re-validate preconditions at execution time, not just at request time.
- **Authorization of the approver.** The person approving must actually hold authority for that action, verified at decision time — the agent requesting approval doesn't get to choose its own approver.
- **Audit trail.** Log who approved what, with which arguments, when, and what executed — this is why logging middleware is outermost (Part 2).
- **Timeouts and escalation.** No response is also a decision path: escalate, auto-reject after a deadline, or fall back to a safe default. Never auto-approve on timeout for destructive actions.
- **Checkpoint storage is sensitive.** Checkpoints contain conversation history and business state; encrypt at rest, control access, and apply retention/deletion policies (GDPR-style erasure must reach checkpoints and sessions, not just the main database).

**Follow-ups to be ready for:**

- *"Checkpointing vs session persistence?"* Session = conversation memory for an agent (Part 2). Checkpoint = whole-workflow execution state for pause/resume/recovery. A resumed workflow needs both, and the checkpoint is what binds them.
- *"How is this different from just saving state in my database manually?"* You can — that's what the framework is doing — but you get consistent superstep boundaries, pending-request tracking, and resume semantics instead of hand-rolling a state machine per workflow. Hand-rolled is where the "crashed between steps" bugs live.
- *"Streaming while paused?"* Workflow execution emits events (started, executor completed, `RequestInfoEvent` for pending requests, `SuperStepCompletedEvent` carrying the checkpoint); hosts stream these to UIs so users see progress and the pending-approval state in real time.

## Model answer 5: evaluation before shipping, and regression detection

**Question:** *How do you evaluate an agent built on the framework before shipping — what do you measure beyond "the demo worked," and how do you catch regressions when you change a prompt or swap a model?*

**Model answer:**

Agents are non-deterministic software, so evaluation is not a test phase, it is a permanent subsystem — the equivalent of CI for behavior. "The demo worked" measures one happy path, once, with the developer watching. I evaluate on four layers:

**1. A golden dataset of representative tasks.** Curate real (or realistic) cases: typical requests, edge cases, adversarial inputs, known past failures. Each case has expected outcomes — not exact wording, but checkable properties: correct tool called with correct arguments, answer grounded in retrieved documents, refusal where required, task completed within budget. This dataset is versioned like code and grows with every production incident — every failure becomes a regression case.

**2. Layered metrics, because "quality" is not one number:**

- *Task success:* did it accomplish the goal (end-state checks against systems of record, not just plausible text)?
- *Tool behavior:* right tool, right arguments, no unnecessary calls, no forbidden calls. Tool-call accuracy is measurable deterministically and catches most agent regressions.
- *Groundedness/faithfulness:* are claims supported by retrieved context? (Critical for RAG agents; check citations actually support statements.)
- *Safety/policy:* refusal correctness, PII handling, injection resistance.
- *Operational:* latency (p50/p95), tokens and cost per task, turns to completion, escalation-to-human rate.
- *Per-agent and end-to-end:* in multi-agent systems, evaluate each agent on its contract *and* the composed workflow, because composition failures (bad handoffs) don't show up in unit evals (Part 1's cost-of-splitting, made measurable).

**3. Judges, used carefully.** Deterministic checks first (schema validity, tool/argument match, end-state assertions). LLM-as-judge for fuzzy criteria (helpfulness, tone, groundedness) — but a judge is itself a model: calibrate it against human labels, use rubrics with concrete criteria rather than "rate 1–10," watch for judge bias toward verbose answers, and never let the same uncalibrated judge be the only gate. Human review on a sampled slice keeps the whole system honest.

**Framework support (1.29.0):** evaluation is built in, not bolted on — `await agent.EvaluateAsync(queries, evaluator)` with `LocalEvaluator` / `EvalItem` / `ExpectedToolCall` for deterministic tool-call checks, `run.EvaluateAsync(...)` for workflows, and `FoundryEvals` (package `Microsoft.Agents.AI.Foundry`) for hosted relevance/coherence-style evaluators. Use those types in an interview answer instead of hand-waving "we would build an eval harness."

**4. Regression discipline on every change.** Any prompt edit, model swap, tool-description change, or framework upgrade runs the full eval suite in CI against the baseline, with pass/fail thresholds per metric — not a single aggregate score that lets a safety regression hide inside a quality improvement. Model swaps specifically: run old and new side by side on the same dataset (and shadow traffic where feasible), compare quality *and* cost/latency, and roll out gradually with production monitoring, because offline evals never cover the full distribution. In production, keep measuring: sampled human review, user feedback signals, drift in tool-call patterns, cost per task — and feed failures back into the golden dataset. Evaluation is a loop, not a gate you pass once.

**Follow-ups to be ready for:**

- *"How many eval cases do you need?"* Enough to cover the behavior surface and detect changes that matter; dozens of well-chosen cases beat thousands of trivial ones. Statistical honesty: small sets detect big regressions; claim accordingly.
- *"Offline evals pass but production fails — why?"* Distribution shift: real users, real data messiness, longer conversations, tool failures. Hence shadow/canary deployment and production sampling, not just CI.
- *"Evaluating the workflow vs the agent?"* Both, per above; plus trajectory evaluation — was the *path* (sequence of tools/handoffs) sane, or did it succeed by luck after flailing? Lucky success is a regression waiting to happen.

## Observability: you cannot operate what you cannot trace

Agent Framework emits **OpenTelemetry** traces/metrics/logs — enable it with `.AsBuilder().UseOpenTelemetry()` on the agent (and `UseLogging()` for structured logs): spans for agent runs, model calls, tool calls, workflow executors, with token usage, latency, and outcomes. Export to Azure Monitor/Application Insights, Aspire dashboard locally, or any OTel backend. Interview points:

- Multi-agent debugging is distributed-systems debugging; trace IDs must flow across agents, tools, and MCP calls so one user request is one trace.
- Log decisions, not just events: which tool was chosen, what was filtered, what was approved/denied, which checkpoint resumed. This is the audit trail from Part 2's logging-outermost rule.
- Watch the operational signals: cost per task, turns per task, tool error rates, approval wait times, checkpoint age. Alert on behavior drift, not just exceptions — agents fail by doing the wrong thing successfully.

## Security: the agent is a confused deputy unless you design otherwise

- **Prompt injection** is the defining threat: untrusted content (user input, retrieved documents, tool results, MCP tool descriptions) tries to steer the agent. Defenses are layered: content filtering (Part 2), least-privilege tools (Part 1), approval for destructive actions (above), output validation, and never treating model output as trusted input to downstream systems.
- **Identity and authorization:** the agent acts with *someone's* permissions — the user's (delegated, preferred for user-scoped actions) or a service identity (scoped as narrowly as possible). Authorize inside tools on every call; the model's intent is not an authorization decision.
- **Data boundaries:** sessions, checkpoints, memory stores, and traces all contain sensitive data. Encryption, retention, erasure, and tenant isolation apply to all of them. Multi-tenant agents must isolate sessions/memory per tenant by construction, not by prompt.
- **Supply chain:** MCP servers and third-party tools are code/text entering your trust boundary — allowlist, pin versions, review tool descriptions, sandbox where possible.

## Hosting and deployment

Options, from most to least managed — name the tradeoff, not just the list:

| Option | What you get | Tradeoff |
|---|---|---|
| Microsoft Foundry / Azure AI Agent Service (hosted agents) | Managed runtime, identity, scaling, observability integration | Platform constraints; Azure-centric |
| Self-host in ASP.NET Core / Python service (Container Apps, AKS, App Service) | Full control; agents/workflows behind your APIs; AG-UI-style streaming to front ends | You own scaling, checkpoint/session storage, uptime |
| Embedded in an existing app | Lowest latency/integration cost | Lifecycle coupled to the host app |

Self-hosting API note (1.29.0): the hosting packages (`Microsoft.Agents.AI.Hosting`, `Microsoft.Agents.AI.Hosting.OpenAI`) are still **prerelease** — install them explicitly as prerelease. The shape is `builder.AddAIAgent("name", ...)` in DI, then `app.MapOpenAIResponses(hostedAgent)` / `app.MapOpenAIChatCompletions(...)` to expose OpenAI-compatible endpoints; session persistence goes through `AgentSessionStore` (default `InMemoryAgentSessionStore` — bring your own durable store for production). A2A hosting similarly moved to `AddA2AServer` + `MapA2AHttpJson`/`MapA2AJsonRpc` + `MapWellKnownAgentCard`; the old `app.MapA2A(...)` is removed.

Production checklist regardless of host: durable session + checkpoint storage (not in-memory), secrets in Key Vault/managed identity (no API keys in code), per-request identity propagation, token/cost budgets enforced in middleware, timeouts and cancellation that actually propagate to model/tool calls, graceful handling of model-provider outages (retries with backoff, fallback model, queueing), and versioned prompts/tools so a bad deploy can roll back like any other release.

## The whole series on one page

- **Agent** = model + instructions + tools + session. **Workflow** = graph of executors (agents or code). Split agents on context/privilege/parallelism/model/ownership boundaries; splitting costs coordination, tokens, and debuggability. *(Part 1)*
- **AgentSession** = short-term conversation state; **context providers** = long-term memory/RAG injected around runs; **middleware** = decorator-pattern onion for governance. Long conversations break via overflow, cost, attention dilution, and stale context — manage context deliberately. *(Part 2)*
- **Middleware order:** logging outermost (audit everything), then content filtering (reject early), then tool approval innermost (human sees final arguments). *(Part 2)*
- **Human-in-the-loop:** checkpoint state durably, emit approval request, stop; resume from checkpoint on decision. Restart during the wait is a non-event. Idempotency, approval expiry, and audit make it safe. *(Part 3)*
- **Evaluation:** golden dataset, layered metrics, deterministic checks before LLM judges, CI regression gates on every prompt/model/tool change, production monitoring feeding new cases. *(Part 3)*
- **Production:** OpenTelemetry tracing end to end, least-privilege tools, injection-aware design, durable state, budgets, and hosting chosen by control-vs-managed tradeoff. *(Part 3)*

If I can say each of those paragraphs out loud, with the reasoning behind it, I am ready for the interview. That was the point of writing it down.

---
layout: post
title: "Microsoft Agent Framework Patterns, Day 1: Single Agent vs Workflow"
description: "Day 1 of a 10-day Microsoft Agent Framework patterns series: when one agent with tools is enough, when to split into a workflow, what the split costs, a runnable C#/.NET example of both, an enterprise agent platform sketch, and today's practice exercise."
date: 2026-12-18 19:00:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, workflows, dotnet, csharp, system-design, interview]
series: agent-framework
series_day: 1
---

# Microsoft Agent Framework Patterns, Day 1: Single Agent vs Workflow

{% include series-nav.html %}

> **Updated 2026-12-18 for the latest APIs:** all C# names in this post were re-verified against **Microsoft.Agents.AI 1.29.0** and current Microsoft Learn docs. The preview-era `AgentThread` / `GetNewThread()` / `CreateAIAgent(...)` names are gone: the current API is `AgentSession`, created with `await agent.CreateSessionAsync()`, serialized with `agent.SerializeSessionAsync(session)` / `agent.DeserializeSessionAsync(json)`, and agents are created with `AsAIAgent(...)`. If you see "thread" in older posts or docs, it means what is now called a session.

This is Day 1 of a 10-day series on Microsoft Agent Framework patterns. Each day takes one pattern, explains the decision behind it, shows runnable C#/.NET code, and ends with a practice exercise and interview questions. The goal is not to memorize APIs — it is to be able to say, in an interview or a design review, *why* you would build it this way and what it costs.

> **Working code:** the complete runnable C# example for this post is in [Blog-Demo-Apps/agent-framework-patterns/day-01-single-agent-vs-workflow](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/agent-framework-patterns/day-01-single-agent-vs-workflow) — clone, set `OPENAI_API_KEY`, `dotnet run`.

Today's pattern is the first decision every agent system forces on you:

> **Do I build one agent with good instructions and tools, or do I split the work across multiple agents connected by a workflow?**

## The concept, as a model answer

Here is the answer I want to be able to give cold:

> Start with a single agent. One agent is one model, one set of instructions, a set of tools it can call, and a conversation session. It decides for itself, turn by turn, which tool to call next and when it is done. That is the cheapest thing to build, debug, evaluate, and run: one prompt to tune, one trace to read, one place where behavior lives.
>
> Split into a workflow when the *structure* of the work matters more than the model's freedom to improvise. A workflow is a graph: nodes (executors) that can be agents or plain deterministic code, connected by edges that pass messages. The order of steps is defined by your code, not chosen by the model. You split when you need a step to always happen (a review, a compliance check, an approval), when different steps need different instructions, tools, models, or permissions, when steps can run in parallel, or when you need to checkpoint, pause for a human, and resume.
>
> The split is not free. Every extra agent is another model call: more latency, more tokens — in a sequential workflow each agent typically sees the conversation accumulated so far, so context grows as you add steps — plus more prompts to maintain, more failure modes, and a harder evaluation problem, because now you have to test the handoffs, not just the endpoints. So the rule is: **one agent until a specific, nameable pain forces the split; then split along that seam, not everywhere.**

Three phrases in that answer do the heavy lifting in an interview:

- **"The order is defined by code, not chosen by the model."** That is the whole difference between an agent loop and a workflow graph. An agent is a *policy* the model executes; a workflow is a *program* you execute, where some nodes happen to call models.
- **"Split along a seam."** Good seams are responsibility, trust, and cost: extraction vs. review, read-only tools vs. write tools, a cheap fast model for classification vs. an expensive model for reasoning.
- **"Name the pain first."** "Multi-agent" is not a quality signal. If you cannot say what breaks with one agent, you do not need two.

### A useful mental model

```text
Single agent                          Workflow (sequential)

  user                                  user
    |                                     |
    v                                     v
  [ Agent: instructions + tools ]       [ Agent A: extract ] --+
    |  ^  model decides next step         |                     |
    v  |  (tool calls loop here)          v                     | conversation
  [ tools ]                             [ Agent B: review ] --+  accumulates
    |                                     |
    v                                     v
  answer                                answer (one reply per agent)
```

In Microsoft Agent Framework terms: an agent is an `AIAgent` (most often a `ChatClientAgent` wrapping an `IChatClient` from Microsoft.Extensions.AI). A workflow is a `Workflow` built either by hand with `WorkflowBuilder` (executors and edges) or from prebuilt patterns with `AgentWorkflowBuilder` — `BuildSequential`, `BuildConcurrent`, group chat, handoff, and Magentic. A workflow can itself be wrapped back into an `AIAgent` with `AsAIAgent()`, which is how you compose: a review team becomes one node in a bigger pipeline.

## When to split, and what it costs

### Stay with one agent when

- The task is one coherent job: answer questions over a document set, triage a ticket, draft a reply. One instruction set describes it without contradictions.
- The tool set is small and same-trust: all read-only, or all owned by one team with one permission boundary.
- Latency and cost matter and one model call (plus tool round-trips) already meets the quality bar.
- You are still discovering what the task even is. A workflow freezes a decomposition you have not validated yet; a single agent is how you learn the shape of the problem.

### Split into a workflow when

- **A step must always happen.** "The model usually remembers to check policy" is not a control. If review, redaction, or approval is mandatory, put it in the graph as its own node — ideally deterministic code or a narrowly instructed agent — so it cannot be skipped.
- **Instructions start fighting.** When one prompt contains "be creative" and "be strictly literal," or "use every tool" and "never touch billing," the model arbitrates badly. Separate agents get separate, non-contradictory instructions.
- **Different steps want different models or budgets.** Classification and extraction are cheap-model work; final reasoning may deserve the expensive model. One agent means one model for everything.
- **Trust boundaries differ.** The agent that reads untrusted customer text should not be the agent holding write tools. Splitting lets you give each node only the tools and credentials it needs — this is the agent version of least privilege.
- **Steps are independent and parallelizable.** Three reviewers (security, cost, accessibility) on the same proposal is a concurrent workflow, not one agent doing them serially inside one context.
- **You need durability.** Pause for human approval, checkpoint, resume after a restart, retry one step without redoing the rest — these are workflow properties, not agent properties.

### The cost ledger

| Cost | Single agent | Workflow |
|---|---|---|
| Model calls | 1 per turn (+ tool loop) | ≥ 1 per agent node |
| Latency | One reasoning pass | Sum of steps (sequential) or slowest branch (concurrent) |
| Tokens | Instructions + history once | Each step re-reads accumulated conversation in the default sequential pattern |
| Debugging | One trace, one prompt | Per-node traces; failures can be in a handoff, not a node |
| Evaluation | End-to-end cases | End-to-end **plus** per-step and handoff cases |
| Change safety | Prompt edits can shift everything | You can change/replace one node and re-test that seam |
| Guarantees | Model decides; steps can be skipped | Graph decides; mandatory steps are structural |

The last two rows are why you ever pay the first five. You are buying *guarantees and seams* with *calls and complexity*.

One subtle cost worth naming in an interview: in the default sequential pattern, each agent receives the conversation so far, not just the previous agent's reply. That is usually what you want (the reviewer should see the original ticket, not only the extractor's summary of it), but it means token cost grows with every step, and a bad early message poisons every later context. There is a chain-only variant where each agent sees only the previous reply; reach for it for pure transformations like translation, where earlier context is noise.

## Worked example: one agent that triages a ticket

Scenario: an incoming support ticket needs a severity, a one-line summary, and a next action, using a runbook lookup tool. This is one coherent job with same-trust tools — a single agent is the right starting point.

### Setup

You need a .NET SDK (8 or later; the framework's current packages target modern .NET) and an OpenAI API key. The code reads the key and model from environment variables; `OPENAI_BASE_URL` is optional and lets you point at an OpenAI-compatible endpoint instead. If your shop is Azure OpenAI, the swap is small: build an `AzureOpenAIClient` with your endpoint and credential, call `GetChatClient(deploymentName)`, and the `AsAIAgent(...)` call below stays the same shape.

```bash
dotnet new console -n Day1SingleVsWorkflow
cd Day1SingleVsWorkflow
dotnet add package Microsoft.Agents.AI.OpenAI --version 1.29.0
dotnet add package Microsoft.Agents.AI.Workflows --version 1.29.0

export OPENAI_API_KEY="<your key>"
export OPENAI_MODEL="gpt-4o-mini"        # optional; this is the default below
# export OPENAI_BASE_URL="https://..."   # optional; OpenAI-compatible endpoint
```

On Windows PowerShell, use `$env:OPENAI_API_KEY = "<your key>"` instead of `export`. Package versions move fast in this framework; 1.29.0 is the version this code was written against, so pin it first and upgrade deliberately.

### Program.cs

```csharp
using System.ComponentModel;
using Microsoft.Agents.AI;
using Microsoft.Extensions.AI;
using OpenAI;
using OpenAI.Chat; // AsAIAgent() extension for the OpenAI SDK ChatClient

string apiKey = Environment.GetEnvironmentVariable("OPENAI_API_KEY")
    ?? throw new InvalidOperationException("Set OPENAI_API_KEY first.");
string model = Environment.GetEnvironmentVariable("OPENAI_MODEL") ?? "gpt-4o-mini";
string? baseUrl = Environment.GetEnvironmentVariable("OPENAI_BASE_URL");

OpenAIClient client = baseUrl is null
    ? new OpenAIClient(apiKey)
    : new OpenAIClient(apiKey, new OpenAIClientOptions { Endpoint = new Uri(baseUrl) });

var chatClient = client.GetChatClient(model);

[Description("Look up the runbook entry for a service area, e.g. 'payments' or 'auth'.")]
static string LookupRunbook(
    [Description("The service area mentioned in the ticket.")] string area)
    => area.ToLowerInvariant() switch
    {
        "payments" => "Payments: check the payment-gateway error rate first; page the payments on-call if checkout failures exceed 2% for 5 minutes.",
        "auth" => "Auth: check token-service latency and the identity provider status page before paging.",
        _ => $"No runbook for '{area}'; route to the general on-call queue."
    };

AIAgent triageAgent = chatClient.AsAIAgent(
    instructions: """
        You triage support tickets. For each ticket:
        1. Call LookupRunbook for the service area mentioned.
        2. Reply with exactly three lines: Severity (P1-P4), Summary (one line),
           Next action (one line, grounded in the runbook you retrieved).
        Do not invent facts that are not in the ticket or the runbook.
        """,
    name: "triage",
    tools: [AIFunctionFactory.Create(LookupRunbook)]);

string ticket = """
    Since about 09:40, customers in the EU cannot complete checkout.
    The payment page spins and then times out. Support has ~40 reports so far.
    """;

// A session carries conversation state across turns. Current API (1.29.0):
// AgentSession + CreateSessionAsync (preview builds called this AgentThread).
AgentSession session = await triageAgent.CreateSessionAsync();

Console.WriteLine("=== Single agent ===");
Console.WriteLine(await triageAgent.RunAsync(ticket, session));
```

### Run it

```bash
dotnet run
```

Expected output *shape* (exact wording is model-dependent):

```text
=== Single agent ===
Severity: P1
Summary: EU customers cannot complete checkout; payment page times out since 09:40, ~40 reports.
Next action: Check the payment-gateway error rate; page payments on-call if checkout failures exceed 2% for 5 minutes.
```

Notice what the framework did for you: `AsAIAgent` turned a chat client into an `AIAgent` with instructions and tools; `RunAsync` ran the loop — model reads the ticket, decides to call `LookupRunbook("payments")`, gets the result back, and writes the final answer. You wrote no tool-calling loop. That loop, plus sessions (`AgentSession`, created with `CreateSessionAsync()`, persisted via `agent.SerializeSessionAsync(session)` / `agent.DeserializeSessionAsync(json)`), middleware, and tracing hooks, is the agent abstraction.

Also notice the weakness, because it motivates the split: everything rests on the model *choosing* to call the runbook and *choosing* not to invent facts. For a demo that is fine. For a paging decision, "usually grounded" may not be.

## Second example: split it into a sequential workflow

Now suppose the requirement changes: *every* triage must be reviewed by a second, skeptical pass that checks the severity against the ticket evidence and flags anything ungrounded — and that review must happen even if the first agent is confident. That is a structural guarantee, so it belongs in a graph.

Add this to the same `Program.cs` (the `Microsoft.Agents.AI.Workflows` package is already referenced):

```csharp
using Microsoft.Agents.AI.Workflows;

// ... keep the client/chatClient setup and ticket from above ...

AIAgent extractor = chatClient.AsAIAgent(
    instructions: """
        Extract facts from the support ticket in the conversation.
        Reply with: affected area, start time, user impact, and evidence quotes.
        Facts only; no severity judgement.
        """,
    name: "extractor");

AIAgent reviewer = chatClient.AsAIAgent(
    instructions: """
        You review the extractor's facts against the original ticket.
        Assign Severity (P1-P4) with one line of justification, then list
        any extracted claim that is not supported by the ticket.
        If everything is supported, say "Ungrounded claims: none".
        """,
    name: "reviewer");

Workflow workflow = AgentWorkflowBuilder.BuildSequential(
    "extract-then-review", [extractor, reviewer]);

// Wrap the workflow as an agent so callers use the same RunAsync surface.
AIAgent workflowAgent = workflow.AsAIAgent(name: "triage-workflow");

Console.WriteLine("=== Sequential workflow ===");
AgentResponse response = await workflowAgent.RunAsync(ticket);
foreach (ChatMessage message in response.Messages)
{
    if (message.Role == ChatRole.Assistant && !string.IsNullOrEmpty(message.Text))
    {
        Console.WriteLine($"[{message.AuthorName}] {message.Text}");
    }
}
```

Expected output shape:

```text
=== Sequential workflow ===
[extractor] Affected area: payments/checkout (EU). Start: ~09:40. Impact: checkout
timeouts, ~40 customer reports. Evidence: "customers in the EU cannot complete checkout"...
[reviewer] Severity: P1 — revenue path down for a whole region with growing reports.
Ungrounded claims: none.
```

What changed, mechanically and conceptually:

- **Order is now code.** `BuildSequential` runs extractor, then reviewer, every time. The reviewer cannot be skipped by a confident first agent.
- **Instructions stopped fighting.** The extractor is forbidden from judging severity; the reviewer does nothing but judge and audit. Each prompt is shorter and testable on its own.
- **The reviewer sees everything.** By default the sequential pattern passes the accumulated conversation, so the reviewer checks the extraction against the original ticket — exactly what an audit needs.
- **You paid for it.** Two model calls instead of one, the ticket text is sent twice, latency roughly doubles, and you now own a handoff: if the extractor's format drifts, the reviewer's quality drifts with it.
- **The seam is reusable.** `workflow.AsAIAgent()` means the rest of your app still just calls `RunAsync`. The workflow could later become one node inside a larger pipeline (say, triage → approval → page) without callers changing.

That trade — guarantees and seams, bought with calls and complexity — is the entire Day 1 lesson. Everything else in this series is a variation on where to put the seams.

## System Design with Agents: an enterprise agent platform

The same decision scales up. When many teams want agents, you stop hand-rolling each one and design a platform. Here is the sketch I would draw on a whiteboard, in layers:

```text
Clients (web, Teams/Slack, API, batch jobs)
        |
[ API gateway ]  authN/Z, tenant resolution, rate limits, request IDs
        |
[ Agent service ]  agent registry + versions, session management,
        |          workflow orchestration (sequential/concurrent/handoff),
        |          checkpointing, human-approval pause/resume
        +----> [ Model gateway ]  provider routing, per-tenant quotas,
        |                          fallback, cost metering, prompt caching
        +----> [ Tool / MCP gateway ]  tool registry, per-agent allowlists,
        |                               approval gates, sandboxing, audit log
        +----> [ Data layer ]  session/state store, vector + document stores (RAG),
        |                      secrets, tenant-isolated storage
        |
[ Observability + evaluation ]  traces per run/step/tool call, token & cost
                                accounting, offline eval sets, regression gates
                                on prompt/model changes, feedback capture
```

Key tradeoffs to name out loud:

- **Embedded SDK vs. central platform.** Embedding the framework in each service is fastest and keeps data local, but every team re-solves auth, quotas, tracing, and tool safety. A central platform standardizes those and gives one audit trail, at the cost of becoming a bottleneck and a blast radius. Most enterprises land hybrid: a platform for the cross-cutting layers (model gateway, tool gateway, observability), agents owned by teams.
- **Stateful sessions vs. stateless + external store.** Keeping conversation state in the agent process is simple and fast, but breaks horizontal scaling and resume-after-restart. Externalizing session/checkpoint state costs a store read/write per turn and buys scale-out, durability, and human-in-the-loop pauses that survive deploys.
- **Sync vs. async execution.** Interactive chat wants streaming sync responses; long workflows (research, approvals, batch) want a queue, job IDs, and callbacks. Supporting both on one orchestration core — rather than two stacks — is the design decision that ages best.
- **Tool power vs. blast radius.** The platform's real product is safe action: per-agent tool allowlists, least-privilege credentials per tool, approval gates for writes, and idempotency keys so a retried tool call does not double-charge or double-page. Assume model output is untrusted input to every tool.
- **Multi-tenancy.** Tenant isolation has to cut through every layer: quotas and rate limits at the gateway, data isolation in state/RAG stores, cost attribution per tenant, and noisy-neighbor protection so one tenant's viral agent cannot starve the model gateway for everyone.

Interview follow-ups this sketch invites (have a sentence ready for each): How do you stop a runaway agent loop from burning budget? (Step/token/cost caps per run, enforced in middleware, not in the prompt.) A tool call times out — did it happen? (Idempotency keys + tool-side dedup; never blind-retry writes.) How do you roll out a new model safely? (Shadow traffic + eval-set regression gate + per-agent version pinning.) Where does PII get redacted? (At ingress and before tool/model egress, with the audit log storing hashes/references, not raw payloads.)

**Short practice prompt (10 minutes):** Draw the platform for 10,000 internal users and 200 team-owned agents. Mark where you enforce (a) per-tenant cost caps, (b) approval before a write tool runs, and (c) resume-after-restart for a paused workflow. If a box cannot answer "what happens when this fails?", that is your next design question.

## Today's practice exercise (30–45 minutes)

Build both versions and feel the seam:

1. **(10 min)** Create the console app above and run the single agent on the checkout ticket. Then run it on two tickets you invent: one vague ("the app feels slow today") and one that tempts invention (a ticket mentioning a service area with no runbook). Note where it guesses.
2. **(15 min)** Add the sequential workflow version. Run all three tickets through both. Write down, per ticket: number of model calls, rough latency, and whether the reviewer caught anything the single agent got wrong or invented.
3. **(10 min)** Break it on purpose: change the extractor's instructions to also assign a severity, and watch whether the reviewer still audits independently or just agrees. This is the "instructions fighting / anchoring" failure in miniature — name it in your notes.
4. **(5–10 min)** Write your own 5-sentence model answer to "single agent or workflow?" for a system you actually work on, naming the seam you would split on and the cost you would pay. Say it out loud once; that is the interview rep.

Done when: both versions run, you have three tickets compared side by side, and your model answer names a seam and a cost without hand-waving.

## Interview Q&A

**Q1. When do you split one agent into multiple agents?**
When a step must be guaranteed rather than model-chosen, when instructions conflict, when steps need different models/tools/permissions, when work parallelizes, or when you need checkpoint/pause/resume. Split along a responsibility, trust, or cost seam — and only after naming the pain the single agent actually has.

**Q2. What does the split cost you?**
Extra model calls (latency and tokens; sequential agents re-read the accumulated conversation), more prompts to maintain, handoff failure modes, and a bigger evaluation surface: per-step and handoff tests on top of end-to-end. You are buying structural guarantees and replaceable seams.

**Q3. Is a workflow just "agents calling agents"?**
No. A workflow is a graph of executors; agents are one kind of node, deterministic code is another. The graph — order, branching, parallelism, output selection — is defined by your code. That is precisely what makes mandatory steps mandatory.

**Q4. Sequential vs. concurrent vs. handoff — one line each.**
Sequential: known steps in a fixed order, each building on the conversation so far. Concurrent: independent opinions on the same input, aggregated. Handoff: a conversation that moves between specialists, where the current agent decides who takes over next.

**Q5. How would you keep a multi-agent system debuggable in production?**
Trace every run with per-node spans (agent, model, tokens, tool calls), log the messages crossing each edge, cap steps/tokens/cost per run in middleware, and evaluate each node and handoff against its own cases — so a bad final answer localizes to a node or a seam, not "the agents."

## Day 1 takeaway

One agent is a policy the model executes; a workflow is a program you execute. Start with the policy, split into the program only where a guarantee, a trust boundary, or a cost difference demands it — and be able to itemize what the split bought and what it charged. Tomorrow, Day 2 builds on this seam: giving the single agent tools safely, and where tool approval belongs.

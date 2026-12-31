---
layout: post
title: "Microsoft Agent Framework Patterns, Day 2: Orchestration Patterns"
description: "Day 2 of a 10-day Microsoft Agent Framework patterns series: one end-to-end customer-support scenario where a main agent delegates to three sub-agents, exactly what prompt and context each sub-agent gets, how async completion works without polling, and where sequential, concurrent, handoff, group chat, and magentic each fit."
date: 2026-12-18 23:20:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, orchestration, multi-agent, dotnet, csharp, system-design, interview]
series: agent-framework
series_day: 2
---

# Microsoft Agent Framework Patterns, Day 2: Orchestration Patterns

{% include series-nav.html %}

Day 2 of the 10-day Microsoft Agent Framework patterns series. Day 1 was *one agent or a workflow?* Today: once you have several agents, **who decides who does what, what does each agent actually see, and how do the pieces come back together?**

Working code for everything below (C#/.NET, packages pinned to **Microsoft.Agents.AI 1.29.0**, verified as the latest stable release on NuGet on Dec 18, 2026): [Blog-Demo-Apps/agent-framework-patterns/day-02-orchestration-patterns](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/agent-framework-patterns/day-02-orchestration-patterns). It is docs-checked against 1.29.0 but was not compile-tested in the environment it was published from (no .NET SDK there) — run it and check the console output against the claims in this post. That check *is* today's practice.

## One scenario, end to end

No disconnected snippets today. One customer message that is secretly three jobs:

> "Hi, this morning around 09:50 (EU) your checkout page spun and timed out. I retried and it went through, order ORD-1042. But my banking app shows TWO amounts of EUR 89. I want the duplicate refunded today. Also: is my order actually coming, or did the timeout eat it?"

Three different kinds of truth are needed, owned by three different systems:

1. **Billing** — was the customer charged twice, or is one amount only an authorization hold?
2. **Technical** — what broke at checkout, is it resolved, does order ORD-1042 actually exist?
3. **Policy** — what are we allowed to promise? (A refund "today" for a hold is a promise we cannot keep.)

So the design is a **main (orchestrator) agent delegating to three sub-agents**, then combining:

```text
customer message (+ internal notes only the main agent sees)
        |
        v
  [ orchestrator agent ] ---- brief ----> [ billing-agent ]   -- tool --> payment system
        |                   ---- brief ----> [ technical-agent ] -- tool --> incident system
        |                   ---- brief ----> [ policy-agent ]    -- tool --> policy store
        |                                        |
        |<----------- three answers -------------+
        v
  one combined customer reply
```

## The three questions that actually matter

### 1. Who writes the sub-agent's prompt?

Two authors, two layers — this is the part people hand-wave:

- **The developer** writes each sub-agent's *instructions* at build time: role, output contract, grounding rules, which tools it may use. The orchestrator cannot rewrite these. In code, `billingAgent` is created with instructions like "answer ONLY the billing question… never promise a refund; that is the policy agent's call" and exactly one tool, `GetPaymentStatus`.
- **The orchestrator (an LLM)** writes the *task prompt* at run time: the brief it passes when it delegates. It constructs that brief from the customer message, guided by *its own* developer-written instructions ("brief must contain the order id… never contains the customer's email or internal notes") and by the tool descriptions the developer wrote for each delegation tool.

So: developer defines the *contract* (role + brief requirements), LLM fills in the *instance* (this customer's order id, this question). If a brief comes out wrong, you fix it at the contract layer — orchestrator instructions or tool description — not by hoping the model tries harder.

### 2. What context does each sub-agent get — and not get?

In this example, delegation goes through explicit wrapper functions exposed to the orchestrator as tools. The wrapper is where isolation is enforced in code, not in prose:

```csharp
async Task<string> DelegateAsync(string label, AIAgent subAgent, string taskBrief)
{
    Console.WriteLine($"--- delegating to {label} ---");
    Console.WriteLine($"    task brief (the sub-agent's whole context): {taskBrief}");

    AgentSession isolatedSession = await subAgent.CreateSessionAsync();
    AgentResponse result = await subAgent.RunAsync(taskBrief, isolatedSession);

    Console.WriteLine($"--- {label} done ---");
    return result.Text;
}
```

Each sub-agent receives exactly three things: its developer instructions, the brief, and its own tool results. It does **not** receive:

- the orchestrator's session/history,
- the other sub-agents' briefs or answers (billing never learns what policy said),
- the internal account notes (email, VIP status, churn flag) that only the orchestrator saw,
- tools outside its lane (billing cannot query incidents; technical cannot touch payments).

That isolation is a feature, three times over: **least privilege** (a prompt-injected customer message can't make the billing agent promise refunds), **cost** (each sub-agent reads a short brief, not a growing shared history), and **debuggability** (the printed brief is the complete input — you can replay a sub-agent alone). The price: the orchestrator must put *everything needed* into the brief, because the sub-agent cannot ask "wait, which order?" — a missing fact in the brief is a wrong or hallucinated answer downstream. Brief-writing quality is the real skill in this pattern.

Framework note: `subAgent.AsAIFunction()` also turns an agent into a tool for another agent, with the framework handling the invocation. I used explicit wrappers here because today the point is to *see* the brief and the fresh session. In production, prefer whichever makes the boundary auditable for your team.

### 3. How does a sub-agent signal completion? (No polling.)

Async/await, all the way down. The orchestrator's `RunAsync` starts a tool-calling loop; when the model calls `AskBillingAgent`, the framework invokes the wrapper and **awaits the returned `Task<string>`**. The sub-agent's own `RunAsync` completing *is* the completion signal — its `AgentResponse.Text` becomes the tool result handed back to the orchestrator model, which then decides its next step (delegate the next part, or synthesize). Nobody polls a status endpoint, nobody checks a flag. If you run a built-in workflow orchestration instead of agent-as-tool delegation, the same idea appears as an event stream from the workflow run (agent output events, completion events, and request events when a human must approve something) — you consume events as they arrive; you still don't poll.

Failure is part of the contract too: if a sub-agent throws or times out, the wrapper should return a structured "could not verify X" result rather than letting the orchestrator improvise. The orchestrator instructions here say: if specialists disagree or can't verify, say what is still being checked instead of guessing.

## How the results are combined

Combination is also two-layer. The developer writes the *shape* in the orchestrator's instructions: direct answer first (charged twice? order coming?), then money / what happened / next steps, promise only what policy allowed. The LLM writes the *instance*: it reads the three tool results in its own context and synthesizes one reply. Note the asymmetry — sub-agents are isolated from each other, but the orchestrator sees everything. That makes the orchestrator the single place where contradictions surface (billing says "hold, not a charge"; customer demanded a refund today; policy says don't promise one) and the single place you evaluate end-to-end quality.

The honest cost ledger for this shape: 4 model calls minimum (orchestrator + 3 specialists, plus tool round-trips), latency is the sum if delegations happen one after another, and you now maintain four prompts whose interactions need tests. What you buy: each specialist is narrow, grounded in one system of record, and independently testable; the policy boundary is structural, not a hope.

## Where the five built-in patterns fit — same scenario

Microsoft Agent Framework ships five prebuilt multi-agent orchestrations in `Microsoft.Agents.AI.Workflows`, all reachable from `AgentWorkflowBuilder`. Here is each one mapped onto *this* checkout scenario, because "which pattern" is a question about control flow, not about agents:

| Pattern | Entry point (1.29.0) | Who decides next | This scenario, in that pattern |
|---|---|---|---|
| Sequential | `AgentWorkflowBuilder.BuildSequential(...)` | Fixed order in code | Extract facts → billing check → policy check → draft reply, each step consuming the accumulated conversation. Right when order is a compliance property: policy must see billing's verdict before any promise is drafted. |
| Concurrent | `AgentWorkflowBuilder.BuildConcurrent(...)` | Everyone at once | Billing, technical, and policy all get the same input in parallel; an aggregator combines. Right here *if* the three questions are truly independent — lowest latency, but each agent sees the full input (no brief-level isolation) and policy can't react to billing's finding. |
| Handoff | `AgentWorkflowBuilder.CreateHandoffBuilderWith(initialAgent)` | Current agent, via a handoff call | A triage agent reads the message and transfers the *conversation* to billing, which later hands to policy. Right when it's one conversation moving between specialists and the customer may reply mid-flow. Control moves; there is no central combiner. |
| Group chat | `AgentWorkflowBuilder.CreateGroupChatBuilderWith(managerFactory)` | A `GroupChatManager` | Billing, technical, and policy discuss in a shared conversation, manager picks who speaks, rounds bounded. Right when specialists must *argue* — e.g. policy challenges billing's "just refund it" — and you can afford the tokens. Shared context is the point and the risk. |
| Magentic | `AgentWorkflowBuilder.CreateMagenticBuilderWith(managerAgent)` | A planning manager agent | A manager builds a task plan, delegates, tracks progress in a ledger, replans when stuck. Right when you *don't know the decomposition in advance* — a novel incident where nobody knows which specialists are needed. Heaviest pattern; needs budgets and termination rules. |

And the pattern in today's code — **hierarchical delegation (agent-as-tool)** — sits beside these: the orchestrator stays in control, briefs are explicit, results return to one combiner. Choose it when decomposition is known but briefs must be tailored per specialist and context isolation matters.

**"Magentic"** — spelled with an *a*, not "magnetic" — comes from Microsoft Research's **Magentic-One** multi-agent system (AutoGen lineage). The idea: a manager agent maintains a task ledger (facts gathered, plan) and a progress ledger (is it done, is it stuck, who acts next), dynamically planning and delegating to specialists instead of following a fixed graph. It is the most flexible and the most expensive pattern, and the one where "who decides" is most fully handed to a model — which is exactly why it needs the strongest guardrails: max rounds, cost budget, plan review, and a hard stop.

The interview-ready rule: **fixed order → sequential; independent opinions → concurrent; conversation moves to a specialist → handoff; specialists must iterate on each other → group chat; plan itself is unknown → magentic; known decomposition + tailored briefs + one combiner → hierarchical delegation.** If you can't say which of those your problem is, you don't have an orchestration problem yet — you have a decomposition problem.

## Run it

```bash
dotnet new console -n Day2OrchestrationPatterns
cd Day2OrchestrationPatterns
dotnet add package Microsoft.Agents.AI.OpenAI --version 1.29.0
dotnet add package Microsoft.Agents.AI.Workflows --version 1.29.0
# replace Program.cs with the one from the example folder, then:
export OPENAI_API_KEY=sk-...
dotnet run
```

Expected shape of output (wording varies by model): three `delegating to ...` blocks printing each brief, each specialist's short answer, then one combined reply whose direct answer is "not charged twice — one capture, one hold that auto-releases in 3–5 business days; your order exists and is coming," with no promise of a refund today. If your run promises that refund, the policy boundary failed — find out whether the brief, the policy answer, or the synthesis dropped it. That debugging path is the lesson.

## System design with agents, Day 2: multi-agent customer support system

Today's design prompt is this scenario at scale. Sketch it in layers:

```text
channels (chat/email/voice)
  -> gateway: auth, tenant, rate limit, PII redaction, idempotency key
  -> router/triage: intent + risk classification (cheap model), queue by SLA
  -> orchestrator service: delegation, brief construction, budgets, timeouts
  -> specialists: billing / technical / policy / shipping
       each: own instructions, own tools (least privilege), own session
  -> systems of record via tool gateway: payments, orders, incidents, CRM
       (authz per specialist identity, audit log per tool call)
  -> synthesis + policy gate: deterministic checks before send
       (no refund promise without capture, no PII echo, tone/brand)
  -> human handoff queue: low confidence, high value, angry customer, eval-flagged
cross-cutting: tracing per delegation, evals per specialist + end-to-end,
               cost accounting per ticket, replay from stored briefs
```

Tradeoffs to be able to defend: hierarchical delegation vs handoff (one combiner and audit point vs natural multi-turn specialist conversation); brief isolation vs shared history (privacy/cost vs specialists missing context); parallel fan-out vs sequential policy-after-billing (latency vs promise safety); where the deterministic policy gate sits (never trust synthesis alone for money promises); how you cap cost per ticket (max delegations, model tiers, cache policy lookups); what happens when a specialist times out (partial answer + human queue, never silent invention).

Interview follow-ups to prepare: How do you eval a system whose briefs are LLM-written? (Store briefs; eval specialists on fixed briefs, eval orchestrator on brief quality, eval end-to-end on outcomes.) How do you stop a specialist from being prompt-injected via customer text in the brief? (Brief is data, instructions are developer-owned, tools are least-privilege, output gate is deterministic.) When does this become magentic? (When ticket types are novel enough that decomposition can't be pre-written — and then, what budget stops it?)

## Practice today (30–45 minutes)

1. Run the example. Verify the three isolation claims from the console: briefs contain no email/internal notes; no specialist mentions another's facts; final reply promises only what policy allowed. (15 min)
2. Break it on purpose: change the fake payment tool to return a duplicate *capture*. Confirm the final reply flips to an immediate refund — and trace which brief carried that decision. (10 min)
3. Add a fourth specialist (shipping) with its own tool, touching only orchestrator instructions + tool list. Then write, in your tracker notes, one sentence each: when you'd switch this design to concurrent, and when to handoff. (15 min)

Check Day 2 off in the tracker (pattern + design) when done.

## Interview Q&A, rapid fire

**Q: Who writes sub-agent prompts?**
Developer writes instructions (role/contract) and delegation tool descriptions; the orchestrator LLM writes each run-time task brief inside that contract.

**Q: How do sub-agents signal completion?**
They don't signal — completion is awaited. Tool-call `Task` completion returns the result to the orchestrator; workflow orchestrations expose an event stream. Polling is a design smell here.

**Q: Who decides what context each sub-agent gets?**
The developer designs the boundary (fresh session, brief-only, least-privilege tools); the orchestrator LLM selects the facts inside that boundary. Audit the briefs to verify both layers.

**Q: Magentic vs group chat?**
Group chat: manager picks who speaks next in a shared conversation. Magentic: manager plans the whole task, keeps task/progress ledgers, delegates and replans. Group chat coordinates discussion; magentic coordinates work.

**Q: Biggest failure mode of hierarchical delegation?**
Brief quality. An underspecified brief produces a confident, grounded-in-nothing specialist answer, and synthesis faithfully combines it. Mitigate with brief contracts, stored-brief evals, and a deterministic output gate.

Tomorrow, Day 3: tools as a contract — because today's specialists are only as trustworthy as the tools and descriptions underneath them.

---
layout: post
title: "Microsoft Agent Framework Interview Guide, Part 1: Agents, Workflows, Tools, and When to Split"
description: "Interview-ready Microsoft Agent Framework: what it is, Semantic Kernel and AutoGen lineage, single agent vs multi-agent workflow with a full model answer, orchestration patterns, tools, function calling, MCP, A2A, and OpenAPI."
date: 2026-12-18 17:40:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, multi-agent, workflows, mcp, semantic-kernel, autogen, dotnet, python, interview]
---

# Microsoft Agent Framework Interview Guide, Part 1

> **Updated 2026-12-18 for the latest APIs:** all C# names in this post were re-verified against **Microsoft.Agents.AI 1.29.0** and current Microsoft Learn docs. The preview-era `AgentThread` / `GetNewThread()` / `CreateAIAgent(...)` names are gone: the current API is `AgentSession`, created with `await agent.CreateSessionAsync()`, serialized with `agent.SerializeSessionAsync(session)` / `agent.DeserializeSessionAsync(json)`, and agents are created with `AsAIAgent(...)`. If you see "thread" in older posts or docs, it means what is now called a session.

This is Part 1 of a three-part interview guide I wrote to prepare for Microsoft Agent Framework questions:

- **Part 1 (this post):** what the framework is, agents vs workflows, the single-agent vs multi-agent decision, orchestration patterns, tools, function calling, and MCP.
- **Part 2:** [conversation state, sessions, context and memory providers, and middleware](https://loneshark99.github.io/ai/system-design/2026/12/19/Microsoft-Agent-Framework-Interview-Guide-Part-2-State-Memory-And-Middleware.html)
- **Part 3:** [human-in-the-loop, checkpointing, observability, evaluation, security, and hosting](https://loneshark99.github.io/ai/system-design/2026/12/19/Microsoft-Agent-Framework-Interview-Guide-Part-3-Human-In-The-Loop-Evaluation-And-Hosting.html)

The five questions I kept getting asked — and fumbling — are answered in full across the series:

1. Single agent with many tools vs multi-agent workflow: when do you split, and what does it cost? *(this post)*
2. How do conversation state and memory work across turns, and what breaks when a conversation gets very long? *(Part 2)*
3. Where do logging, content filtering, and tool-call approval go in middleware, and why does order matter? *(Part 2)*
4. How do you pause for human approval, persist, and resume — including across a process restart? *(Part 3)*
5. How do you evaluate an agent before shipping and catch regressions when a prompt or model changes? *(Part 3)*

## What Microsoft Agent Framework actually is

Microsoft Agent Framework is Microsoft's open-source SDK for building AI agents and multi-agent workflows, in **.NET (C#) and Python**. The one-sentence lineage that interviewers like to hear:

> It is the successor that merges **Semantic Kernel** and **AutoGen** into one framework: Semantic Kernel brought the production/enterprise engineering (typed plugins, dependency injection, middleware/filters, observability), AutoGen brought the multi-agent research patterns (conversational agents, group chat, orchestration experiments). Agent Framework keeps both halves and adds graph-based workflows, checkpointing, and human-in-the-loop as first-class concepts.

Three design commitments explain most of the API surface:

1. **Standards-based connectivity.** Tools and agents connect over open protocols — **MCP** (Model Context Protocol) for tools, **A2A** (Agent2Agent) for agent-to-agent communication, and **OpenAPI** for existing REST APIs. You are not locked into one vendor's plugin format.
2. **Model/provider portability.** The same agent code can sit on Azure OpenAI, OpenAI, other model providers, or local models. The framework abstracts the chat client; your instructions, tools, and workflow graph stay yours.
3. **Prototype-to-production path.** The same concepts you prototype with — agents, sessions, middleware — are the ones you host, trace with OpenTelemetry, checkpoint, and evaluate. There is no rewrite between demo and production, which was the historical pain with research frameworks.

A useful mental model: **an agent is a model plus instructions plus tools plus a conversation session; a workflow is a graph whose nodes (executors) can be agents or plain code, connected by typed messages.** Everything else — middleware, context providers, checkpointing — hangs off those two nouns.

## The core building blocks

| Concept | What it is | Interview one-liner |
|---|---|---|
| Agent | LLM + instructions + tools; runs a turn, may call tools, returns a response | "The unit of reasoning." |
| AgentSession | The conversation state an agent carries across turns | "The unit of memory." (Part 2) |
| Tool / function | A callable the model can invoke, described by a schema | "The unit of action." |
| Workflow | A directed graph of executors (agents or code) exchanging messages | "The unit of orchestration." |
| Executor | A workflow node; can wrap an agent or deterministic logic | "Agents are just one kind of node." |
| Middleware | Cross-cutting pipeline around agent runs and tool calls | "The unit of governance." (Part 2) |
| Context provider (`AIContextProvider`) | Supplies/extracts context (memory, RAG) around each run | "Memory as a pipeline stage." (Part 2) |
| Checkpoint | Persisted workflow state enabling pause/resume | "Durability for long-running work." (Part 3) |

## Model answer 1: single agent with many tools vs multi-agent workflow

**Question:** *Agent Framework gives you both single agents and multi-agent workflows. When would you reach for a workflow with multiple agents instead of one agent with more tools, and what's the cost of splitting it up?*

**Model answer:**

Start from the default: **one agent with good tools is the right answer until you can name a specific reason to split.** A single agent has one context window, one instruction set, one reasoning loop. It is simpler to prompt, simpler to evaluate, cheaper per task (no inter-agent message overhead), and when it fails, there is exactly one place to look. Most "multi-agent" demos would work better as one agent with five well-described tools.

You split when one of these pressures becomes real:

1. **Separation of concerns / context isolation.** Each agent gets its own instructions, its own context window, and only the tools it needs. A research agent that reads 50 documents should not pollute the context of the writing agent that drafts the summary; a billing agent should never even *see* the refund-issuing tool that only the payments agent holds. Splitting is how you enforce least privilege and keep each prompt small enough to be reliable. Tool overload is real: as the tool list grows into the dozens, tool-selection accuracy drops, because every tool description competes for the model's attention on every turn.
2. **Parallelism.** Independent subtasks can run concurrently — fan out to a pricing agent, an inventory agent, and a shipping agent, then join. A single agent calls tools largely sequentially inside one reasoning loop; a workflow graph makes the parallelism explicit and bounded.
3. **Different models for different jobs.** A cheap, fast model for classification/routing, an expensive reasoning model for the hard step, a specialized model for code. One agent means one model for everything; a workflow lets you spend tokens where they matter.
4. **Deterministic control flow around non-deterministic steps.** Real systems have steps that must happen in order, with validation, retries, and human approval between them. A workflow graph gives you that skeleton — sequential, conditional, looping edges — with agents only at the nodes that genuinely need reasoning. "The model decides everything" is not an architecture for a regulated process.
5. **Independent ownership, evaluation, and reuse.** Teams can own, version, evaluate, and deploy agents separately, and reuse the same agent in several workflows. This is the microservices argument, with the same caveats.

**The cost of splitting** — and you must name it, because this is what separates a senior answer from a demo answer:

- **Coordination overhead.** Every handoff is a message that must be serialized, understood, and re-grounded by the receiving agent. Context gets summarized, and summarization loses detail. Latency adds up: N agents means N model calls minimum.
- **Cost multiplication.** Each agent re-reads its instructions and context on every turn. Token spend grows superlinearly with chattiness between agents.
- **Debugging and observability get harder.** A failure is now "which agent, which handoff, what did it actually receive?" You need distributed tracing (OpenTelemetry) from day one, not as an afterthought.
- **Emergent failure modes.** Agents can loop, disagree, hand off in circles, or each assume the other handled an error. You need termination conditions, turn limits, and explicit error ownership in the graph.
- **Evaluation surface explodes.** You now evaluate each agent *and* the composition; a prompt change in one agent can break another's assumptions.

So the decision rule I use: **split on boundaries of context, privilege, parallelism, model choice, or ownership — never just because the task feels big.** If none of those boundaries exist, one agent with more tools wins. And when you do split, prefer a workflow graph with explicit edges over free-form agent chatter, because the graph is where you put validation, approval, checkpointing, and termination.

**Follow-ups to be ready for:**

- *"Isn't an agent-as-a-tool the same as a workflow?"* — Agent-as-tool is the middle ground: a parent agent calls a sub-agent like a function and gets a result back. You keep one reasoning loop in charge, gain context isolation for the subtask, and avoid full graph orchestration. Reach for it before a full workflow.
- *"How do you stop multi-agent loops?"* — Hard caps: max turns/iterations per agent and per workflow, explicit termination conditions on edges, timeouts, and a budget (tokens/cost) enforced in middleware. Never rely on the model deciding it is done.
- *"Sequential vs concurrent vs handoff vs group chat?"* — See orchestration patterns below.

## Orchestration patterns

Agent Framework ships named orchestration patterns (from its AutoGen heritage) plus general graph workflows. Know what each is *for*:

| Pattern | Shape | Use when | Watch out |
|---|---|---|---|
| Sequential | A → B → C pipeline | Each step refines the previous output (draft → review → polish) | Latency adds; early errors propagate |
| Concurrent | Fan-out, then aggregate | Independent perspectives/subtasks (pricing + inventory + shipping) | Aggregation quality; partial failures |
| Handoff | Agent transfers control to a specialist | Triage/routing (support bot → billing specialist) | Loops; lost context at handoff |
| Group chat | Agents discuss under a manager/speaker selection | Brainstorming, debate, review panels | Cost and termination; hardest to make deterministic |
| Magentic | Orchestrator plans, delegates, tracks progress, replans | Open-ended tasks needing a plan (research reports) | Most powerful, most expensive, most to evaluate |
| Graph workflow | Explicit nodes/edges, conditions, loops, sub-workflows | Production processes needing control, approval, checkpointing | More upfront design |

The interview-grade point: **patterns are conveniences; the graph workflow is the production substrate.** Patterns compile down to the same executor/message machinery, which is why checkpointing, streaming events, and human-in-the-loop work uniformly across them.

## Tools and function calling

A tool is how an agent acts on the world. In .NET you typically expose a method with a description; the framework generates the JSON schema the model sees:

```csharp
[Description("Gets the current stock level for a SKU in a warehouse.")]
static async Task<int> GetStockLevel(
    [Description("The product SKU, e.g. 'ABC-123'")] string sku,
    [Description("Warehouse code, e.g. 'SEA1'")] string warehouse)
{
    // real lookup here
    return await inventory.GetAsync(sku, warehouse);
}

var agent = chatClient.AsAIAgent(
    instructions: "You help warehouse staff check inventory. Always confirm the warehouse before answering.",
    tools: [AIFunctionFactory.Create(GetStockLevel)]);
```

Here `chatClient` is the OpenAI SDK `ChatClient` (`using OpenAI.Chat;`, package `Microsoft.Agents.AI.OpenAI` 1.29.0); `AsAIAgent(...)` is the current extension that turns it into a `ChatClientAgent`. For Azure OpenAI the same shape applies via `AzureOpenAIClient.GetChatClient(deployment).AsAIAgent(...)`, and the Responses API variant is `GetResponsesClient().AsAIAgent(model: ..., instructions: ...)`. If you already have a Microsoft.Extensions.AI `IChatClient`, construct `new ChatClientAgent(chatClient, instructions, name, description, tools)` directly.

What actually matters, and what I got asked about directly:

- **Descriptions are prompts.** The model chooses tools and fills arguments based on names and descriptions. Annotate every parameter with what it means, its format, and an example. Vague descriptions are the number-one cause of wrong tool calls — this is prompt engineering with a schema.
- **Validate everything server-side.** The model's arguments are untrusted input, exactly like user input from a web form. Check types, ranges, formats (regex where appropriate), reject bad characters, and authorize the *action*, not just the call. A tool that deletes records must re-check permission inside the tool, every time.
- **Least privilege by construction.** Give each agent only the tools its job needs (see Model Answer 1). Prefer narrow tools (`CancelOrder(orderId)`) over general ones (`RunSql(query)`). The narrower the tool, the smaller the blast radius of a bad call.
- **Approval for destructive tools.** Wrap dangerous tools in `ApprovalRequiredAIFunction` (Microsoft.Extensions.AI): `new ApprovalRequiredAIFunction(AIFunctionFactory.Create(CancelOrder))`. The run then returns `ToolApprovalRequestContent` items instead of executing; you reply with `request.CreateResponse(approved: true/false)` in the same session (Part 3). Read-only tools flow freely.
- **Idempotency and errors.** Tools get retried — by the framework, by the model, by users. Make write tools idempotent (idempotency keys) and return structured, model-readable errors ("SKU not found; did you mean ABC-124?") so the agent can recover instead of hallucinating around a stack trace.
- **Tool results are context too.** A tool returning 10 MB of JSON will blow the context window. Paginate, summarize, and return only what the model needs for the next decision.

## MCP, A2A, and OpenAPI: where tools come from

- **MCP (Model Context Protocol)** is the standard way to expose tools (and resources/prompts) from a separate server process. Agent Framework agents can consume MCP servers as tool sources — in current .NET you use the official MCP C# SDK directly (`using ModelContextProtocol.Client; await using var mcpClient = await McpClient.CreateAsync(new StdioClientTransport(...)); var tools = await mcpClient.ListToolsAsync();` then pass them as `AITool`s to `AsAIAgent`); there is no framework-specific MCP factory, and the old `McpClientFactory`/`IMcpClient` names are gone. Your own tools can likewise be published as MCP servers for other clients. Interview point: MCP decouples *who provides the capability* from *which agent framework consumes it* — the same inventory MCP server serves your Agent Framework app, a Copilot, or another vendor's agent. The security corollary: an MCP server is a trust boundary. Pin/allowlist servers, authenticate, and treat tool descriptions from a third-party server as untrusted text that enters your prompt (tool-poisoning / prompt-injection surface).
- **A2A (Agent2Agent)** is the equivalent for whole agents: discover another agent's capabilities (agent card), send it tasks, get results — across vendors and organizations. Use MCP for tools, A2A for agents. Version note: as of 1.29.0 the core packages are stable, but `Microsoft.Agents.AI.A2A` is still a release candidate (1.29.0-rc1) and the hosting packages are prerelease — pin exact versions and expect churn there.
- **OpenAPI** tools wrap existing REST APIs from their spec, so a decade of enterprise APIs becomes agent-callable without rewriting them. The gotcha is the same as function calling: spec quality (descriptions, examples) determines call quality, and you should curate which operations you expose rather than dumping an entire API surface on the model.

## .NET and Python: same concepts, idiomatic surfaces

The framework is one conceptual model with two SDKs. .NET leans on dependency injection, `IChatClient` (Microsoft.Extensions.AI), typed executors, and ASP.NET Core hosting; Python leans on async, decorators for tools, and its own workflow builder. In an interview, say which you'd pick and why: .NET when the surrounding system, team, and hosting are .NET/Azure (my case — enterprise agent/MCP platform work in C#), Python when the ML/data ecosystem around the agent dominates. Concepts — agents, sessions, middleware, workflows, checkpointing — transfer one-to-one, which is precisely the point of the unified framework.

## Rapid-fire Q&A

**Q: Agent vs chatbot vs workflow — what's the difference?**
A chatbot answers; an agent answers *and acts* through tools in a reasoning loop; a workflow is a controlled graph of steps, some of which may be agents. If the path is fixed, you want a workflow (or plain code), not an agent improvising the path.

**Q: When should you NOT use an agent at all?**
When the task is deterministic (a query, a calculation, a fixed pipeline), when latency/cost budgets are tight, or when correctness must be provable. Agents trade determinism for flexibility; don't pay that price for a lookup table.

**Q: How does the model decide to call a tool?**
The framework sends tool schemas with the prompt; the model emits a structured tool call (name + arguments) instead of text; the framework executes it, appends the result to the conversation, and calls the model again. That loop — model → tool → model — is the agent run. Middleware wraps both the run and each tool call (Part 2).

**Q: What's an executor?**
A workflow node. It receives typed messages, does work (call an agent, run code, call an API), and emits messages along edges. Agents-as-executors is what lets you mix deterministic code and reasoning in one graph.

Next: [Part 2 — state, memory, and middleware](https://loneshark99.github.io/ai/system-design/2026/12/19/Microsoft-Agent-Framework-Interview-Guide-Part-2-State-Memory-And-Middleware.html), where the session/context-provider model and the middleware ordering question get the full treatment.

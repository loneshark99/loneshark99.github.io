---
layout: post
title: "Microsoft Agent Framework Interview Guide, Part 2: Conversation State, Memory, and Middleware"
description: "Interview-ready model answers on Agent Framework sessions, context and memory providers, the middleware/decorator pattern, long-conversation failure modes, and middleware ordering: logging outermost, then content filtering, then tool-call approval."
date: 2026-12-18 17:41:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, memory, middleware, context-providers, sessions, dotnet, interview]
---

# Microsoft Agent Framework Interview Guide, Part 2: State, Memory, and Middleware

> **Updated 2026-12-18 for the latest APIs:** all C# names in this post were re-verified against **Microsoft.Agents.AI 1.29.0** and current Microsoft Learn docs. The preview-era `AgentThread` / `GetNewThread()` / `CreateAIAgent(...)` names are gone: the current API is `AgentSession`, created with `await agent.CreateSessionAsync()`, serialized with `agent.SerializeSessionAsync(session)` / `agent.DeserializeSessionAsync(json)`, and agents are created with `AsAIAgent(...)`. If you see "thread" in older posts or docs, it means what is now called a session.

Part 2 of my Microsoft Agent Framework interview guide. [Part 1](https://loneshark99.github.io/ai/system-design/2026/12/19/Microsoft-Agent-Framework-Interview-Guide-Part-1-Agents-Workflows-And-Tools.html) covered agents vs workflows, when to split into multiple agents, tools, and MCP. [Part 3](https://loneshark99.github.io/ai/system-design/2026/12/19/Microsoft-Agent-Framework-Interview-Guide-Part-3-Human-In-The-Loop-Evaluation-And-Hosting.html) covers human-in-the-loop, checkpointing, evaluation, and hosting.

This part answers the two questions I personally fumbled in practice, so they get full model answers:

2. How does the framework handle conversation state and memory across turns — and what breaks when a conversation gets very long?
3. Where do logging, content filtering, and tool-call approval go in the middleware pipeline, and why does the order matter?

## First, the vocabulary (because interviews test it)

- **AgentSession:** the conversation state object (`Microsoft.Agents.AI.AgentSession`). It holds the message history for one conversation with an agent, and it is what you persist and reload to continue a conversation across requests, processes, or days. One agent, many sessions. Never share a session across users; that is a data-leak bug, not a design choice. Current API (1.29.0): `AgentSession session = await agent.CreateSessionAsync();` then `await agent.RunAsync(message, session)`; persist with `JsonElement json = await agent.SerializeSessionAsync(session);` and restore with `AgentSession restored = await agent.DeserializeSessionAsync(json);` — note serialization lives on the *agent*, not the session. (Preview builds called this `AgentThread` with `GetNewThread()`; that name no longer exists.)
- **Context provider (`AIContextProvider`):** a pipeline component that runs around each agent invocation. On the way *in*, it can inject context into what the model sees (retrieved documents, user profile, memories). On the way *out*, it can extract and store new context (facts to remember, summaries). This is the hook where RAG and long-term memory plug in.
- **Middleware:** cross-cutting interceptors around agent runs and around tool calls — logging, filtering, approval, retries, budgets. Structurally it is the **decorator pattern** (the word I kept forgetting): each middleware wraps the next stage, can act before it, after it, modify inputs/outputs, or short-circuit entirely. If you know ASP.NET Core middleware, you already know the shape — an onion, entered outside-in, exited inside-out.

That last sentence is the key insight for both questions: **context providers and middleware are layers around the run.** Entering the layers, you assemble what the model sees; leaving them, you persist what should be remembered and record what happened.

## Model answer 2: conversation state and memory across turns

**Question:** *How does the framework handle conversation state and memory across turns — sessions, context providers — and what starts to break when a conversation gets very long?*

**Model answer:**

Separate three kinds of memory, because they have different mechanisms and different failure modes:

**1. Short-term memory — the session.** Each turn appends messages (user, assistant, tool calls, tool results) to the session. On the next turn, the framework sends the session history plus the new message to the model. The session is serializable state: you store it (database, cache, blob) keyed by conversation/user, reload it per request, and the agent is effectively stateless between requests — which is what makes horizontal scaling possible. The agent object holds configuration (instructions, tools); the session holds the conversation.

**2. Long-term / semantic memory — context providers.** Facts that should survive beyond one session ("user prefers aisle seats", "their account is enterprise tier") don't belong in raw history. A context provider extracts them after a run and stores them in a memory store (vector store, database); before a later run — possibly a different session, days later — it retrieves the relevant ones and injects them as context. RAG over documents is the same shape: retrieve on the way in, inject, answer grounded. The provider pattern means memory strategy is pluggable without touching agent logic. In current .NET you subclass `AIContextProvider` (override `ProvideAIContextAsync` / `StoreAIContextAsync`), or use the message-only `MessageAIContextProvider`; conversation history itself is a separate `ChatHistoryProvider` (built-in: `InMemoryChatHistoryProvider`). Both are configured on `ChatClientAgentOptions` (`ChatHistoryProvider`, `AIContextProviders`) — the old `ChatMessageStore` name is gone.

**3. Working state — workflow/executor state.** In a workflow, executors hold typed state that is checkpointed with the workflow (Part 3). That is process state ("which steps completed, what did step 2 produce"), distinct from conversation memory.

**What breaks as a conversation gets very long** — this is the part interviewers actually probe:

- **Context window overflow.** History grows every turn; eventually instructions + history + tool results exceed the model's window. Something must give: truncation (drop oldest), summarization/compaction (replace old turns with a summary), or retrieval (keep history in a store, inject only relevant slices). Each loses information differently: truncation loses early facts silently, summarization loses detail and can distort, retrieval can miss the one message that mattered.
- **Cost and latency grow linearly (or worse).** You re-send and re-pay for the entire history on every turn. A 200-turn conversation costs dramatically more per turn than a 5-turn one, and time-to-first-token degrades.
- **Attention dilution / "lost in the middle."** Even within the window, models weight the beginning and end of context more than the middle. Critical instructions or facts buried mid-history get ignored; the agent appears to "forget" things that are technically still in context.
- **Tool-result bloat.** One verbose tool result (a huge JSON dump, a full document) permanently inflates every subsequent turn unless you prune or summarize tool outputs in the session.
- **Stale and contradictory context.** Old statements ("ship to my old address") remain in history and compete with new ones. Without explicit state management, the model arbitrates contradictions by vibes.
- **Prompt-injection persistence.** Malicious content that entered the session once (a poisoned document, a tool result) keeps influencing every later turn. Long sessions are a persistence mechanism for attacks, not just for memory.

**The production answer** is a deliberate context strategy, implemented in context providers/middleware, not hope: cap history with a sliding window plus a rolling summary; extract durable facts to long-term memory and drop them from raw history; prune/summarize tool results after use; pin critical instructions outside the truncatable region; and measure token usage per turn so growth is visible before it is an outage. In short: **the session is a cache of the conversation, not the database of record for everything the agent knows** — treat it with the same eviction discipline you'd give any cache.

**Follow-ups to be ready for:**

- *"Session vs context provider — which stores what?"* Session = this conversation's messages. Provider = cross-conversation memory and retrieved knowledge, injected per run.
- *"How do you resume a conversation on another server?"* Persist the session (and workflow checkpoint) in shared storage; any instance can reload and continue. In-memory sessions don't survive restarts or scale-out.
- *"Summarization risks?"* The summary becomes ground truth; errors compound. Mitigate with structured state extraction (facts into fields) rather than free-text summaries where correctness matters.

## Model answer 3: middleware order — logging, filtering, approval

**Question:** *Where would you put logging, content filtering, and tool-call approval in the middleware pipeline, and why does the order matter?*

**Model answer:**

Middleware is an onion: the first registered is the outermost — it sees the request first and the response last. My order, outermost to innermost:

**1. Logging / observability (outermost).** Logging wraps everything so it captures *every* outcome: successful runs, blocked content, denied approvals, exceptions. If logging sits inside the content filter, then blocked requests — exactly the ones security wants in the audit trail — never get logged. Audit completeness requires the logger to be the first thing entered and the last thing exited. (With redaction: log metadata, tool names, decisions, token counts; be careful logging raw prompts/results containing PII — log references or redacted forms per your compliance rules.)

**2. Content filtering / safety (next).** Filter user input (and later, model output) before anything expensive or dangerous happens: prompt-injection checks, PII detection/redaction, policy violations, Azure AI Content Safety-style checks. Filtering before tool approval means a malicious or disallowed request is rejected before a human is ever bothered to approve a tool call derived from it — you don't spend human attention on requests that should never have gotten that far. It also means filtered content never reaches tools or downstream systems.

**3. Tool-call approval (innermost, closest to execution).** Approval wraps the actual tool invocation: when the model requests a sensitive tool, the pipeline pauses, presents the exact call (tool + arguments) to a human, and executes only on approval. It belongs closest to the tool because it must see the *final, validated* arguments — after filtering and any argument sanitization — so the human approves precisely what will run, not an earlier draft of it. Approving something that later gets modified by another layer is approving a fiction.

**What breaks if you flip them:**

- *Logging inside filtering:* blocked/attack traffic invisible; audit gaps; incident response flies blind.
- *Approval outside filtering:* humans asked to approve calls that policy would have rejected; approval fatigue; a poisoned request gets a human's stamp before safety checks run.
- *Filtering inside approval:* the human approves, then the filter blocks — confusing UX and a misleading audit record ("approved but didn't run, why?"), or worse, output filtering skipped on the approved path.
- *Logging innermost:* you only log what executed; denials, blocks, and errors — the interesting cases — vanish.

The general principle, worth stating explicitly: **observe everything (outermost), reject the impermissible early, and put human judgment as close as possible to the irreversible action, seeing exactly what will execute.** The same logic orders the rest of a real pipeline: authentication/authorization and rate limiting early (cheap rejections first), budgets/quotas before model calls, retries around the flaky operation itself, and error handling that converts failures into model-readable results rather than crashing the run.

A sketch of the shape in .NET-flavored pseudocode:

```csharp
AIAgent agent = chatClient.AsAIAgent(instructions: instructions, tools: tools)
    .AsBuilder()
    .UseLogging()        // outermost: sees everything, including blocks (built-in)
    .Use(runFunc: ContentFilterMiddleware)  // custom middleware: reject impermissible input/output early
    .UseToolApproval()   // innermost: human sees final arguments (built-in)
    .Build();
```

Honest API note (1.29.0): `UseLogging()` and `UseToolApproval()` are real built-ins on `AIAgentBuilder`, as is `UseOpenTelemetry()`. There is **no** built-in `UseContentFiltering()` — content/policy filtering is custom middleware you write with `.Use(runFunc: ...)` (agent-run middleware) or `.Use(functionMiddleware)` (per-tool-call), or the Purview integration (`.WithPurview(...)`, package `Microsoft.Agents.AI.Purview`). Anyone showing you a one-line content-filtering call is showing pseudocode; the ordering argument is the durable part.

**Follow-ups to be ready for:**

- *"Agent-level vs tool-level middleware?"* Agent middleware wraps the whole run (input/output, budgets, tracing); tool middleware wraps each function invocation (approval, argument validation, per-tool rate limits). Approval and validation belong at tool level; logging/tracing at both, correlated by run ID.
- *"Where do retries go?"* Around the operation that fails (model call, tool call), inside logging so every attempt is recorded, with backoff and a cap — and never blindly retry non-idempotent tools.
- *"How is this different from Semantic Kernel filters?"* Same decorator idea, generalized: SK had function-invocation and prompt-rendering filters; Agent Framework middleware covers agent runs and tool calls in one pipeline model, in both .NET and Python.

## State, memory, and middleware: how they compose

One run, end to end, tying it together:

1. Request arrives; session is loaded from storage.
2. Logging middleware opens a trace/span for the run.
3. Content filtering checks the incoming message.
4. Context providers inject retrieved documents and long-term memories.
5. Model reasons; may request tool calls.
6. Each tool call passes validation and, if sensitive, human approval; executes; result appended to the session.
7. Output filtering checks the response.
8. Context providers extract facts worth remembering; session is persisted (possibly compacted).
9. Logging closes the span with outcome, tokens, latency, decisions.

If you can walk an interviewer through that sequence and defend each layer's position, you have answered questions 2 and 3 and most of their follow-ups.

Next: [Part 3 — human-in-the-loop, checkpointing, evaluation, security, and hosting](https://loneshark99.github.io/ai/system-design/2026/12/19/Microsoft-Agent-Framework-Interview-Guide-Part-3-Human-In-The-Loop-Evaluation-And-Hosting.html).

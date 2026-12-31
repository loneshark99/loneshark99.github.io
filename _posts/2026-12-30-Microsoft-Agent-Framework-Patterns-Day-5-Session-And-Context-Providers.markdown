---
layout: post
title: "Microsoft Agent Framework Patterns, Day 5: Session and Context Providers"
description: "Day 5 of a 10-day Microsoft Agent Framework patterns series: the agent is stateless, the AgentSession holds everything — ChatHistoryProvider for the transcript, AIContextProvider for profile/RAG/long-term memory, ProviderSessionState, serialize/restore, and why per-user state in provider fields is a data leak — with a runnable C#/.NET example, a RAG + agents design, and today's practice exercise."
date: 2026-12-30 09:56:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, memory, rag, dotnet, csharp, system-design, interview]
series: agent-framework
series_day: 5
---

# Microsoft Agent Framework Patterns, Day 5: Session and Context Providers

{% include series-nav.html %}

Day 4 wrapped the agent in middleware. Today is what the agent *remembers* — and the first thing to get right is that the agent itself remembers nothing.

> **Working code:** the complete runnable C# example is in [Blog-Demo-Apps/agent-framework-patterns/day-05-session-and-context-providers](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/agent-framework-patterns/day-05-session-and-context-providers) — clone, set `OPENAI_API_KEY`, `dotnet run`. Packages pinned to `Microsoft.Agents.AI.OpenAI` **1.29.0**, verified against NuGet and Microsoft Learn on 2026-12-29 (1.29.0 is still the latest stable); docs-checked, not compile-tested in the authoring environment (no .NET SDK there).

## The concept, as a model answer

> The **agent is stateless**; the **`AgentSession`** holds everything a conversation accumulates. You create one with `await agent.CreateSessionAsync()`, pass it to every `RunAsync`, and persist it between requests with `agent.SerializeSessionAsync(session)` / `agent.DeserializeSessionAsync(json)` — note serialization lives on the *agent*, not the session. One agent, many sessions, one per conversation. Never share a session across users: that is a data-leak bug, not a design choice.
>
> Two different providers plug into the session, and confusing them is the classic interview tell. **`ChatHistoryProvider`** is short-term memory: the transcript itself, loaded before each run and stored after it. The built-in `InMemoryChatHistoryProvider` keeps messages in the session state (it is the default for OpenAI Chat Completion); a custom one loads/saves from your database, Redis, or blob store. Some services instead keep history server-side — then the session carries a remote conversation id and there is no local transcript to manage. Pick **one** history owner; mixing local and service-managed history is how conversations silently fork.
>
> **`AIContextProvider`** is everything else the model should know: user profile, retrieved documents (this is where RAG plugs in), long-term memories, dynamic instructions, even per-run tools. It has two hooks: `ProvideAIContextAsync` runs *before* each run and returns an `AIContext` (instructions, messages, tools to add), and `StoreAIContextAsync` runs *after* each run to extract what is worth remembering. Short-term memory is a `ChatHistoryProvider`; long-term memory is an `AIContextProvider`. Both attach to the same agent via `ChatClientAgentOptions` (`ChatHistoryProvider`, `AIContextProviders`).
>
> And the rule that matters most in production: **one provider instance is shared across all sessions.** A provider may hold a database *client* in a field, but never a per-user *key*, id, or fact. Per-session state goes in the session itself via `ProviderSessionState<T>` — which is also exactly what makes serialize/restore carry it across process restarts. State in provider fields works perfectly in your single-user demo and leaks one customer's data into another's conversation in production.

```text
RunAsync("What is my name?", sessionA)
  |
  v
[ChatHistoryProvider]  -> load transcript for sessionA
[AIContextProviders]   -> ProvideAIContextAsync: inject profile/RAG context
    [Agent + model loop]   (sees: instructions + history + injected context)
[AIContextProviders]   -> StoreAIContextAsync: extract + remember new facts
[ChatHistoryProvider]  -> store the new request/response messages
  |
  v
AgentResponse        (sessionA now holds the updated state; persist it)
```

## The example: teach it, restore it, isolate it

The runnable example configures both providers explicitly — note the reducer: history grows forever, context windows do not, so something has to cap what gets replayed to the model.

```csharp
AIAgent agent = chatClient.AsAIAgent(new ChatClientAgentOptions
{
    Name = "support-agent",
    ChatOptions = new() { Instructions = "You are a helpful support assistant..." },
    ChatHistoryProvider = new InMemoryChatHistoryProvider(
        new InMemoryChatHistoryProviderOptions
        {
            ChatReducer = new MessageCountingChatReducer(20),
        }),
    AIContextProviders = [new UserProfileProvider()],
});
```

The custom provider learns a name and a preference. Before each run it injects them as **instructions** — transient, re-added each run. Returning them as `AIContext.Messages` instead would bake a fresh copy into the transcript on every run: same fact, paid for again and again, forever.

```csharp
internal sealed class UserProfileProvider : AIContextProvider
{
    private readonly ProviderSessionState<State> _sessionState =
        new(_ => new State(), nameof(UserProfileProvider));

    public override string StateKey => _sessionState.StateKey;

    protected override ValueTask<AIContext> ProvideAIContextAsync(
        InvokingContext context, CancellationToken cancellationToken = default)
    {
        State state = _sessionState.GetOrInitializeState(context.Session);
        string instructions = state.Name is null
            ? "You do not know the user's name yet."
            : $"The user's name is {state.Name}. Address them by name." +
              (state.Preference is null ? "" : $" They prefer {state.Preference}.");
        return new ValueTask<AIContext>(new AIContext { Instructions = instructions });
    }

    protected override ValueTask StoreAIContextAsync(
        InvokedContext context, CancellationToken cancellationToken = default)
    {
        // Extract facts the USER stated ("my name is ...", "I prefer ...")
        // and SaveState them into the session. Deterministic parsing in
        // the example; a cheap extractor model or memory service in prod.
        ...
    }
}
```

Then the demo proves the three properties you actually care about:

```csharp
AgentSession sessionA = await agent.CreateSessionAsync();
await agent.RunAsync("Hi! My name is Yash and I prefer short answers.", sessionA);
await agent.RunAsync("What is my name, and how do I like my answers?", sessionA);

// Persist + restore: same conversation, new object, any machine.
JsonElement saved = await agent.SerializeSessionAsync(sessionA);
AgentSession restored = await agent.DeserializeSessionAsync(saved);
await agent.RunAsync("Remind me — who am I talking as?", restored);

// Isolation: same agent, same provider instance, fresh session.
// It must know NOTHING about Yash.
AgentSession sessionB = await agent.CreateSessionAsync();
await agent.RunAsync("What is my name?", sessionB);
```

Both the transcript and the profile ride along in the serialized JSON, because both live in the session state bag. Store that JSON in your database keyed by *your own* session id, verify ownership before resuming, and the conversation survives restarts, deploys, and load-balancer hops.

## Tradeoffs and gotchas

- **History is not memory.** Replaying the whole transcript is the most expensive, least reliable memory you can build: it costs tokens every run, and the model still has to *find* the fact in the pile. Extract facts into a provider; keep the transcript for coherence, capped by a reducer or compaction.
- **Reducer choice is a product decision.** `MessageCountingChatReducer(20)` is dumb and predictable. Summarization keeps more meaning and adds a model call, latency, and a new way to hallucinate the user's own history back at them. Know which failure you are buying.
- **Only trust what the user stated.** `StoreAIContextAsync` sees request *and* response messages. Letting the model's own output write into long-term memory unexamined is how a hallucination becomes a permanent "fact" about the user — and how prompt injection gets persistence.
- **Provider output is trusted input.** The framework does not sanitize what a context provider injects, including system-role messages. A provider that injects retrieved documents is an injection surface: retrieved text is data, not instructions, and your instructions should say so.
- **Session ids are capabilities.** Whoever presents a session can resume that conversation, including service-managed conversation ids. Keep them server-side, map them from your own authenticated session, and check ownership on every resume.
- **Old names are gone:** preview builds called this `AgentThread` with `GetNewThread()` and `ChatMessageStore`; current API is `AgentSession`, `CreateSessionAsync()`, `ChatHistoryProvider`/`InMemoryChatHistoryProvider`. If a sample shows the old names, it predates the current release — do not copy it.

## System design with agents, Day 5: RAG + agents

**Prompt:** design a support agent that answers from a large, changing document corpus, per-tenant, with citations.

```text
[Ingestion]  docs -> chunk -> embed -> vector index (tenant-scoped)
                  ^ change feed / re-embed on update, delete on revoke
[Request]    user -> agent (session per conversation)
                  |
                  v
             [AIContextProvider: retrieval]
                  rewrite query (use session history) -> hybrid search
                  (vector + keyword, tenant filter IN the query)
                  -> rerank -> top-k chunks + source ids
                  |
                  v
             [Model] answer ONLY from chunks, cite source ids
                  |
                  v
             [Eval gate] groundedness check, citation validity,
                         abstain ("I don't know") below threshold
```

- **Retrieval as a context provider vs a tool:** provider = always retrieve, predictable cost, model cannot forget; tool = model decides, cheaper on chit-chat, but it *will* sometimes answer from parametric memory instead. For support answers that must be grounded, provider (or forced tool choice) wins.
- **Tenant isolation in the query, not after it:** filter by tenant inside the vector search. Post-filtering leaks through ranking, counts, and timing — and one bug returns another tenant's documents.
- **Freshness is the hard part, not search:** change feeds, tombstones for revoked docs, versioned chunks, and cache invalidation. A perfect index of last month's policy is a wrong-answer machine.
- **Abstention is a feature:** below a retrieval/groundedness threshold, say so and route to a human. An agent that always answers is an agent that sometimes invents policy.
- **Interview follow-ups:** chunking strategy for tables/code? How do you eval retrieval separately from generation? What changes at 100M documents? How do you stop a poisoned document from instructing the agent?

## Practice (30–45 min)

1. **Break isolation on purpose:** move `Name` into a plain field on `UserProfileProvider` instead of `ProviderSessionState`. Run session B, watch it greet Yash, write one sentence on why that is a security bug in a multi-user service — then revert.
2. **Instructions vs Messages:** return the profile as a `ChatMessage` in `AIContext.Messages` instead of `Instructions`. Run three turns, print the history count each time. What is piling up, and what does it cost per run?
3. **Persist to disk:** write the serialized session JSON to a file, exit, and add a startup mode that restores from it. What would you key it by in a real service, and who is allowed to resume whose session?

Setup: `dotnet new console`, `dotnet add package Microsoft.Agents.AI.OpenAI --version 1.29.0`, set `OPENAI_API_KEY` (optionally `OPENAI_MODEL`, `OPENAI_BASE_URL`), `dotnet run`. Expected shape: session A learns the name, the restored session still knows it, fresh session B does not.

## Interview Q&A

**Q: Where does conversation state live in Agent Framework, and how do you persist it?**
In the `AgentSession`, not the agent. Create with `CreateSessionAsync()`, pass to every run, serialize with `agent.SerializeSessionAsync(session)` to JSON, store it keyed by your own session id, restore with `DeserializeSessionAsync`. History-provider and context-provider state both ride in the session state bag.

**Q: ChatHistoryProvider vs AIContextProvider?**
History provider = the transcript (short-term, load before / store after). Context provider = everything else injected around the run (profile, RAG, long-term memory) via `ProvideAIContextAsync`/`StoreAIContextAsync`. Long-term memory belongs in a context provider, not in an ever-growing transcript.

**Q: Your agent greeted user B with user A's name. What happened?**
Per-user state stored in provider (or agent) fields. One provider instance serves all sessions, so fields are shared mutable state across users. Fix: `ProviderSessionState<T>` in the session, keyed state, and an isolation test like session B in the example.

**Q: How do you keep a long conversation inside the context window?**
Cap replayed history with a reducer (`MessageCountingChatReducer`) or compaction/summarization, extract durable facts into a context provider so trimming the transcript does not lose them, and measure token cost per run — history you replay is history you pay for every turn.

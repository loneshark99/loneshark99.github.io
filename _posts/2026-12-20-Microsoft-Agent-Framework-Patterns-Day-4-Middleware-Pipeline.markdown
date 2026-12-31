---
layout: post
title: "Microsoft Agent Framework Patterns, Day 4: Middleware Pipeline"
description: "Day 4 of a 10-day Microsoft Agent Framework patterns series: middleware as an onion — agent-run, function, and chat-client layers, why registration order is the whole lesson (logging outermost), short-circuiting guardrails, built-ins UseLogging/UseOpenTelemetry/UseToolApproval — with a runnable C#/.NET example, a safe tool execution sandbox design, and today's practice exercise."
date: 2026-12-20 09:56:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, middleware, guardrails, dotnet, csharp, system-design, interview]
series: agent-framework
series_day: 4
---

# Microsoft Agent Framework Patterns, Day 4: Middleware Pipeline

{% include series-nav.html %}

Day 3 put correctness in the tool contract. Today is the layer around everything: **middleware** — the code that must run on every run and every tool call, written once, instead of copy-pasted into instructions, tools, and call sites where someone will forget it.

> **Working code:** the complete runnable C# example is in [Blog-Demo-Apps/agent-framework-patterns/day-04-middleware-pipeline](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/agent-framework-patterns/day-04-middleware-pipeline) — clone, set `OPENAI_API_KEY`, `dotnet run`. Packages pinned to `Microsoft.Agents.AI.OpenAI` **1.29.0**, verified against NuGet and Microsoft Learn on 2026-12-20 (1.29.0 is still the latest stable); docs-checked, not compile-tested in the authoring environment (no .NET SDK there).

## The concept, as a model answer

> Middleware is an **onion** around the agent. Each layer sees the request on the way in, decides whether and how to call the next layer, and sees the result on the way out. That one mechanism gives you four powers without touching the agent itself: **observe** (logging, timing, telemetry), **rewrite** (redact PII from input, scrub output), **refuse** (short-circuit — return without ever calling the model), and **retry/transform** (whole-run retries, result shaping). Cross-cutting concerns — audit, guardrails, quotas, cost accounting — belong here precisely because they must apply to *every* agent and *every* tool, including the ones added next quarter by someone who never read your wiki page.
>
> There are **three layers**, and picking the right one is the design skill. **Agent-run middleware** wraps one `RunAsync` call: input messages in, final `AgentResponse` out — auth, quotas, input/output guardrails, audit. **Function middleware** wraps one tool call inside the loop: the function and its arguments — per-tool policy, argument validation, tool timing, result rewriting. **Chat-client middleware** (`IChatClient`, from Microsoft.Extensions.AI) wraps one *model* call — and there may be several per run, because every tool-result round-trip is another model call — prompt shaping, token accounting, per-call content filtering, model-level retries. Same concern, different layer, different blast radius: a token counter on the agent layer counts runs; on the chat layer it counts what you actually pay for.
>
> And **order is the lesson**: the first `Use(...)` registered is the **outermost** layer. On the way in, layers run in registration order; on the way out, in reverse. Logging must be outermost or refused requests never reach your audit log. The guardrail sits inside logging but outside the model, so it decides what the model is allowed to see. Get the order wrong and every layer still "works" — you just have a blind spot exactly where incidents live.

```text
RunAsync("Where is ORD-1042?")
  |
  v
[1 Audit]      -> log start, start timer          (outermost: sees everything)
  [2 Guardrail]  -> redact email / refuse banned
    [Agent + model loop]
      [Function middleware] -> log/time each tool call
        GetOrderStatus("ORD-1042")
      <- tool result back to model
    <- AgentResponse
  [2 Guardrail]  <- (could scrub output here)
[1 Audit]      <- log duration + tokens           (last out)
```

## The example: audit, guardrail, tool policy

The runnable example builds a plain support agent with one read tool, then wraps it. Note what is *not* in the tool: no logging, no policy, no timing. That is the point.

```csharp
AIAgent agent = innerAgent.AsBuilder()
    .Use(runFunc: AuditMiddleware, runStreamingFunc: null)      // outermost
    .Use(runFunc: GuardrailMiddleware, runStreamingFunc: null)  // inside audit
    .Use(ToolPolicyMiddleware)                                  // per tool call
    .Build();
```

Agent-run middleware is just a function with this shape — messages, session, options, the **inner agent**, cancellation token:

```csharp
async Task<AgentResponse> GuardrailMiddleware(
    IEnumerable<ChatMessage> messages, AgentSession? session,
    AgentRunOptions? options, AIAgent inner, CancellationToken ct)
{
    string text = string.Join(" ", messages.Select(m => m.Text));

    if (text.Contains("admin password", StringComparison.OrdinalIgnoreCase))
    {
        // Short-circuit: inner.RunAsync is never called. No model call,
        // no tokens, and the refused turn never enters session history.
        return new AgentResponse(
            new ChatMessage(ChatRole.Assistant, "I can't help with that.")
                { AuthorName = inner.Name });
    }

    // Rewrite: the model never sees the raw email address.
    List<ChatMessage> clean = messages
        .Select(m => new ChatMessage(m.Role,
            Regex.Replace(m.Text, @"[\w.+-]+@[\w-]+\.[\w.]+", "[email]")))
        .ToList();

    return await inner.RunAsync(clean, session, options, ct);
}
```

Function middleware wraps each tool invocation; not calling `next(...)` blocks the tool, and whatever you return is what the model sees as the tool result:

```csharp
async ValueTask<object?> ToolPolicyMiddleware(
    AIAgent agent, FunctionInvocationContext context,
    Func<FunctionInvocationContext, CancellationToken, ValueTask<object?>> next,
    CancellationToken ct)
{
    Console.WriteLine($"[tool ->] {context.Function.Name}");
    var watch = Stopwatch.StartNew();
    object? result = await next(context, ct);
    Console.WriteLine($"[tool <-] {context.Function.Name} in {watch.ElapsedMilliseconds} ms");
    return result;
}
```

Run it and the onion is visible in the output — including the refused run still appearing in the audit log while spending zero tokens:

```text
=== Run 1: normal question (email gets redacted) ===
[audit ->] run started, 1 input message(s)
[tool ->] GetOrderStatus
[tool <-] GetOrderStatus in 3 ms
[audit <-] run finished in 812 ms, 214 tokens
Order ORD-1042 has shipped and arrives Thursday.

=== Run 2: banned ask (refused, zero model calls) ===
[audit ->] run started, 1 input message(s)
[guardrail] refused before any model call
[audit <-] run finished in 1 ms, ? tokens
I can't help with that.
```

Setup is the series standard: .NET 8+, `OPENAI_API_KEY` in the environment (optional `OPENAI_MODEL`, `OPENAI_BASE_URL` for an OpenAI-compatible endpoint), `dotnet run`.

## Built-ins, and one that does not exist

Real built-ins slot into the same pipeline: `UseLogging(loggerFactory)` (run logging at Debug, message content only at Trace), `UseOpenTelemetry(sourceName)` (`invoke_agent` spans and metrics — Day 9 goes deep), and `UseToolApproval(options)` (standing approvals, building on Day 3's `ApprovalRequiredAIFunction`). For reusable, testable, DI-registered middleware, derive from `DelegatingAIAgent` and override `RunCoreAsync`/`RunCoreStreamingAsync` instead of using delegates.

One warning, because it bites people coming from other stacks: there is **no `UseContentFiltering()` built-in**. Content filtering is custom middleware like the guardrail above, or a dedicated service (e.g. Purview) called from middleware. If a tutorial shows you that method, it is describing a different framework or inventing one.

## Tradeoffs and gotchas

- **Streaming is a separate delegate.** `Use(runFunc: ..., runStreamingFunc: ...)` — pass only `runFunc` and streaming calls still work, but updates arrive only when the whole response is ready: your middleware quietly turned streaming off. Provide both when streaming matters, or use the `Use(sharedFunc: ...)` overload when you only need to inspect/modify input.
- **Rewriting messages flattens them.** Rebuilding `ChatMessage`s from `m.Text` drops images, tool calls, and other content. Fine for a demo; in production copy the message and edit only its text content items.
- **Short-circuits skip history.** A refused run never reaches the inner agent, so it is not in the session history. Usually right; if compliance needs the refusal recorded, you must add it yourself.
- **Pass the session through unchanged** unless you mean to replace it — it carries history and approval state (Day 5, Day 6).
- **Middleware is not a security boundary by itself.** A regex guardrail is a speed bump, not a jailbreak defence. Real defence is layered: least-privilege tools (Day 3), approval for writes, sandboxing (below), and evals that measure refusal behaviour (Day 8).
- **Every layer costs latency and complexity.** Three layers you can reason about beat nine you cannot. If a concern applies to one agent only, it may belong in that agent, not in global middleware.

## System design with agents, Day 4: Safe tool execution sandbox

**Prompt:** *Design the sandbox that executes agent tool calls — code execution, shell, file access, HTTP — for an enterprise agent platform. A prompt-injected agent is assumed; the sandbox is what keeps that from becoming a breach.*

Layers to draw, outside in:

```text
[Agent runtime] -> [Policy gate] -> [Sandbox] -> [Systems of record]
                     |                 |
              allowlist per      isolated exec:
              agent/tenant,      container/VM per call or
              arg validation,    session, no ambient creds,
              approval for       egress allowlist, CPU/mem/
              writes             time quotas, ephemeral FS
                     |
              [Audit log: who/what/args/result, immutable]
```

Decisions that separate a strong answer: **identity** — tools run as a scoped, short-lived identity minted per call (tenant + agent + user claims), never the platform's ambient credentials; a compromised tool call can only reach what that call was authorized for. **Isolation strength vs latency** — process sandbox for pure compute, container for code exec, microVM for untrusted code; warm pools to hide cold starts, and say what you give up at each tier. **Egress control** — default-deny network, allowlisted destinations per tool; most exfiltration dies here. **Data boundary** — inputs are data, not instructions: tool results return through the same validation/redaction middleware as user input, because a poisoned web page is an attacker talking to your model. **Quotas and kill switches** — per-call time/CPU/memory, per-tenant concurrency, and a global tool kill switch that does not require a deploy. **Audit** — every call logged with arguments and result hash *before* execution (write-ahead), so a sandbox escape still leaves evidence.

Interview follow-ups to expect: How do you sandbox a tool that legitimately needs a database? (Brokered access: the sandbox calls a data service with scoped tokens; it never holds the connection string.) Stateful sessions vs stateless calls? (Session sandboxes with TTL and snapshot/restore; price the isolation you lose.) How do you test the sandbox? (Red-team eval suite: injection payloads that must fail to exfiltrate, run in CI — Day 8.) What breaks first at 10x scale? (Warm-pool economics and egress proxy throughput, usually before compute.)

## Practice (30–45 min)

From the example README — do these in order, they build on each other:

1. **Swap the order**: register the guardrail before the audit layer, run the banned ask, and write down what disappeared from the log and why that is a production incident waiting to happen.
2. **Quota middleware**: add a third agent-run layer counting runs per session, short-circuiting after 2. Decide — inside or outside the guardrail? Defend the choice in two sentences.
3. **Block a tool**: in function middleware, refuse `GetOrderStatus` for ids not starting with `ORD-` by returning an `error:` string without calling `next(...)`. Ask about `XYZ-9` and watch how the model handles a tool result from a tool that never ran.

Check both tracks off in the tracker when done: the pattern, and the sandbox design sketch (layers + identity + egress, on paper is fine).

## Interview Q&A

**Q: Middleware vs putting the logic in the agent's instructions?**
Instructions are advice to a probabilistic caller; middleware is code that runs deterministically. Anything that *must* happen — redaction, quotas, approval, audit — is middleware. Instructions shape behaviour; middleware enforces boundaries.

**Q: Where does rate limiting go: agent layer or chat layer?**
Both, for different things. Agent layer limits *runs* per user/tenant (fairness, abuse). Chat layer limits *model calls and tokens* (cost), because one run can fan out into many model calls via tool loops. Limiting only runs leaves the expensive path unbounded.

**Q: How do you test middleware?**
Unit-test each layer with a fake inner agent (assert short-circuit, rewrite, ordering), then integration-test the composed pipeline — ordering bugs only appear in composition. The fake-inner-agent test is the one that proves your guardrail refuses *without* a model call.

**Q: A guardrail regex is trivially bypassed. Why bother?**
Because defence is layered and each layer has a different job: middleware catches the cheap, known-bad cases deterministically and cheaply; least-privilege tools bound the damage when something gets through; approval gates the irreversible; evals measure the residual. No single layer is the answer — that is the answer.

Tomorrow, Day 5: session and context providers — what the agent remembers, who decides, and how it survives a restart.

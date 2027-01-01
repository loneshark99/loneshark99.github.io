---
layout: post
title: "Microsoft Agent Framework Patterns, Day 7: Structured Output"
description: "Day 7 of a 10-day Microsoft Agent Framework patterns series: free text is for humans, contracts are for systems — RunAsync<T> typed results, per-call ResponseFormat schemas, raw JSON schema from config, nullable fields for 'not stated', semantic validation after deserialization, plus a human-in-the-loop approval system at scale design."
date: 2027-01-01 09:56:00 -0800
categories: [ai, system-design]
tags: [microsoft-agent-framework, ai-agents, structured-output, json-schema, dotnet, csharp, system-design, interview]
series: agent-framework
series_day: 7
---

# Microsoft Agent Framework Patterns, Day 7: Structured Output

{% include series-nav.html %}

Day 6 was stopping for a human. Today is the quieter failure that happens before that: the agent answers in prose, your code regex-parses the prose, and it works until the model phrases it differently on a Tuesday.

> **Working code:** the complete runnable C# example is in [Blog-Demo-Apps/agent-framework-patterns/day-07-structured-output](https://github.com/loneshark99/Blog-Demo-Apps/tree/main/agent-framework-patterns/day-07-structured-output) — set `OPENAI_API_KEY`, then `dotnet run`. Package pinned to `Microsoft.Agents.AI.OpenAI` **1.29.0**, verified against NuGet and Microsoft Learn on 2027-01-01 (1.29.0 is still the latest stable); docs-checked, not compile-tested in the authoring environment (no .NET SDK there).

## The concept, as a model answer

> **Free text is for humans; contracts are for systems.** The moment another system consumes the agent's answer — a router, a workflow step, a database write, the Day 6 approval gate — the answer must be a schema, not a paragraph. Structured output sends a JSON schema with the request, the model fills it, and your code deserializes into a typed object it can branch on. No regex, no "parse the number after the colon", no silent breakage when phrasing drifts.
>
> In Agent Framework there are three ways in, and picking between them is the interview tell. **Typed:** `await agent.RunAsync<TicketTriage>(ticket)` — the schema is generated from `T`, the result arrives typed in `AgentResponse<T>.Result`, and it supports primitives, arrays, and complex types. Use it when the shape is known at compile time, which is most of the time. **Per-call schema:** set `AgentRunOptions.ResponseFormat = ChatResponseFormat.ForJsonSchema<T>()` and deserialize `response.Text` yourself — for when the schema is chosen at invocation time or you only need the raw JSON. Objects only here: primitives and arrays need a wrapper type. **Raw schema:** `ChatResponseFormat.ForJsonSchema(JsonElement.Parse(schema), name, description)` — for schemas loaded from config or declarative agent definitions, where there is no .NET type at all and the result stays a `JsonElement`. You can also set `ResponseFormat` once at agent creation (`ChatClientAgentOptions.ChatOptions.ResponseFormat`) when every run shares one shape.
>
> Two design rules matter more than the API. First, **`[Description]` attributes are written for the model** — they land in the generated schema, exactly like Day 3's tool parameter descriptions. "Severity" alone gets you vibes; "one of low/medium/high/critical, critical only for outages or data loss" gets you a field you can route on. Second, **nullable is how you say "not stated"**. A non-nullable `string OrderId` pressures the model to invent an order id to fill the hole; `string? OrderId` plus "null if not stated" gives it an honest exit. Most hallucinated-field bugs are schema bugs, not model bugs.
>
> And the limit, stated plainly: **the schema constrains shape, not truth.** A perfectly valid `TicketTriage` can still say severity `low` on an outage, or category `billing` with no order id. Deserialization succeeding means the contract held; whether the *content* is right is semantic validation in your code, then evals (Day 8) to measure how often it is wrong. Anyone who treats structured output as correctness has moved the bug, not fixed it.
>
> Not every agent supports this natively — `ChatClientAgent` does, with a compatible chat client underneath. For agents that don't (a protocol without structured output, a model without the capability), the documented fallback is a decorator agent that makes a second LLM call to convert text into JSON. That works, but price it honestly: an extra call, extra latency, and a conversion step that can itself hallucinate.

```text
ticket text
    |
    v
[agent + JSON schema from TicketTriage]   <- [Description]s guide the model
    |
    v
{"category":"billing","severity":"high","orderId":"ORD-1042","summary":"..."}
    |
    v
deserialize -> TicketTriage               <- shape guaranteed here
    |
    v
semantic validation in YOUR code          <- truth checked here
    |-- billing + no order id  -> ask customer, never guess
    |-- high/critical          -> human queue (Day 6 approval)
    +-- otherwise              -> standard queue
```

## The example: triage a ticket into a typed object

One ticket, all three approaches, then routing on the typed result:

```csharp
AIAgent triageAgent = chatClient.AsAIAgent(
    name: "TicketTriage",
    instructions:
        "You triage support tickets. Extract only what the ticket states; " +
        "never invent an order id, amount, or deadline. If a field is not " +
        "stated, leave it null.");

// 1. Typed: schema from T, result in .Result
AgentResponse<TicketTriage> typed = await triageAgent.RunAsync<TicketTriage>(ticket);
TicketTriage result = typed.Result;

if (result.Category == "billing" && result.OrderId is null)
    Console.WriteLine("ROUTE: billing without an order id -> ask customer, do not guess.");
else if (result.Severity is "high" or "critical")
    Console.WriteLine("ROUTE: high severity -> human queue (Day 6 approval before any refund).");

// 2. Per-call schema: you deserialize response.Text
AgentRunOptions runOptions = new()
{
    ResponseFormat = ChatResponseFormat.ForJsonSchema<TicketTriage>()
};
AgentResponse raw = await triageAgent.RunAsync(ticket, options: runOptions);
TicketTriage parsed = JsonSerializer.Deserialize<TicketTriage>(raw.Text, JsonSerializerOptions.Web)!;

// 3. Raw JSON schema from config: result stays JsonElement
AgentRunOptions schemaOptions = new()
{
    ResponseFormat = ChatResponseFormat.ForJsonSchema(
        JsonElement.Parse(jsonSchema), "TicketTriage", "Support ticket triage")
};
AgentResponse schemaResponse = await triageAgent.RunAsync(ticket, options: schemaOptions);
JsonElement element = JsonSerializer.Deserialize<JsonElement>(schemaResponse.Text);
```

The contract itself — note the descriptions doing Day 3's job again, and the nullable order id:

```csharp
public class TicketTriage
{
    [Description("One of: billing, technical, account, shipping, other.")]
    public string Category { get; set; } = "";

    [Description("One of: low, medium, high, critical. Critical only for outages or data loss.")]
    public string Severity { get; set; } = "";

    [Description("Order id exactly as stated in the ticket, e.g. 'ORD-1042'. Null if not stated.")]
    public string? OrderId { get; set; }

    [Description("One-sentence summary of what the customer needs.")]
    public string Summary { get; set; } = "";
}
```

Streaming caveat: partial JSON is not parseable JSON. With `RunStreamingAsync`, assemble the updates first — `AgentResponse full = await agent.RunStreamingAsync(ticket).ToAgentResponseAsync();` — then deserialize `full.Text`. If the user needs token-by-token display *and* a typed result, you are running two shapes of output; say so in the design instead of discovering it in production.

## Tradeoffs and gotchas

- **Schema is a persisted contract too.** Downstream consumers, stored JSON, eval datasets, and Day 6 checkpoints all bake in field names and enum values. Renaming `orderId` to `order_id` is a migration, not a refactor. Version the schema (`TicketTriageV2`) when the shape must break, and keep old readers alive until stored payloads drain.
- **Enums as strings vs C# enums:** a string field with the allowed values in `[Description]` is forgiving — an unexpected value deserializes and your validation rejects it with a useful error. A C# enum is stricter and can throw on a value the model invented. Either is defensible; pick based on whether you want rejection at deserialize time or at validation time, and handle both paths.
- **Over-constraining backfires.** Twenty required fields on a two-sentence ticket guarantees invention. Required means "always answerable from the input"; everything else is nullable. If a field is null 90% of the time, it probably belongs in a second, targeted extraction pass.
- **Cost and latency are real but small:** the schema rides along on every request (input tokens), and strict-schema modes can add model-side constraint work. That is still cheaper than a retry loop over unparseable prose — measure both before arguing.
- **Validate, then act.** Never feed structured output straight into a side effect. Deserialize, semantic-check, and for anything irreversible hand the exact typed values to the Day 6 approval gate. The typed object is also what makes the approval screen honest: approver sees fields, not a paragraph.
- **Old names are gone:** older material shows `AgentRunResponse` and thread-era types; the current API is `AgentResponse` / `AgentResponse<T>` with `RunAsync<T>`. If a sample parses `response.Text` with string splitting, it predates structured output entirely — do not copy it.

## System design with agents, Day 7: human-in-the-loop approval system at scale

**Prompt:** Day 6's approval gate, but for a whole company — thousands of agents proposing payments, deploys, refunds, and data deletes, and a few hundred humans who must not become the bottleneck or the rubber stamp.

```text
[Agents/workflows] --propose(action, exact args, risk, idempotency key)-->
     |
     v
[Approval service]  policy engine: auto-approve / route / deny by
                    action type, amount, blast radius, requester trust
     |-- auto-approved (low risk, in-policy) --------> [Executor]
     |-- needs human -> [Queue by team/skill/SLA] -> [Approver UI:
     |                    exact action, diff, context, approve/reject/edit]
     +-- denied by policy (self-approval, over limit) -> back to agent
     |
[Checkpoint store]  workflow state parked per pending approval (Day 6)
[Audit log]         who proposed/approved/executed what, when, on what evidence
[Escalation]        SLA timers -> backup approver -> expire + re-propose fresh
```

- **Policy first, humans for exceptions.** At scale the win is not a faster queue, it is fewer items in it: deterministic policy auto-approves the routine (refund under $X, deploy to staging), hard-denies the forbidden (self-approval, prod delete without ticket), and routes only the genuinely judgement-shaped middle to people. Every auto-approve rule is a risk decision with an owner and an audit trail.
- **The proposal is structured data** — today's pattern is the input contract: typed action, exact arguments, blast radius, idempotency key, evidence links. Approvers decide on fields and diffs, not prose summaries the agent wrote about itself.
- **Queueing is scheduling:** route by skill/team, prioritise by SLA and blast radius, batch identical low-risk items, cap per-approver load, and measure approval latency as a product metric — a gate that takes two days teaches teams to route around it.
- **Fatigue is a security metric.** Track approve rate, time-to-decide, and post-approval incident rate per queue. 100% approved in under five seconds means the control is theatre; fix the signal (better context, narrower gating, random deep-review sampling) instead of adding more gates.
- **Interview follow-ups:** approver edits the action instead of approving — who owns the edited version, and does it re-enter policy? Approval granted but execution fails halfway — retry under the same approval or re-propose? Multi-step approvals (manager + finance) without deadlock? How do you prove to an auditor that the executed action is byte-identical to the approved one?

## Practice (30–45 min)

1. **Remove the order id** from the ticket text and run again. `OrderId` must come back null and routing must ask the customer. If the model invents an id, tighten the description/instructions until it doesn't — write down which change fixed it.
2. **Add a `string[] Tags` field.** It works under `RunAsync<T>`. Then try `ResponseFormat` with a bare `List<string>` and confirm why the docs demand a wrapper class; implement the wrapper.
3. **Semantic rule:** severity `critical` requires "outage" or "down" in the ticket; otherwise downgrade to `high` and log it. Decide where this check lives — caller, Day 4 middleware, or a validation step in a workflow — and defend the choice in two sentences.

Setup: `dotnet new console`, `dotnet add package Microsoft.Agents.AI.OpenAI --version 1.29.0`, set `OPENAI_API_KEY`, `dotnet run`. Expected shape: typed triage prints billing/high/ORD-1042 and routes to the human queue; the raw-JSON and `JsonElement` variants print the same category/severity.

## Interview Q&A

**Q: How do you get reliable machine-readable output from an agent?** Structured output: send a JSON schema with the request and deserialize into a typed object — `RunAsync<T>` when the type is known at compile time, `ResponseFormat` with `ChatResponseFormat.ForJsonSchema<T>()` per call, or a raw schema from config when there is no .NET type. Design the schema like a contract: descriptions written for the model, nullable for anything not always stated, required only for what the input always answers. Then validate semantics in code, because the schema guarantees shape, not truth.

**Q: The model keeps inventing values for fields that aren't in the input. Fix?** Usually a schema bug: the field is non-nullable/required, so the model fills the hole. Make it nullable, say "null if not stated" in the description and instructions, and add a validation rule that treats a suspicious value (an order id that doesn't match the ticket text) as a rejection, not data. Measure invention rate in evals before and after.

**Q: Structured output vs tool calling — aren't they the same trick?** Related mechanism, different direction. Tool calling (Day 3) is the model asking *your code* to act, with typed arguments. Structured output is the model *answering* in a typed shape your code consumes. A triage agent uses structured output to classify; the refund it triggers is a tool call behind Day 6 approval. Confusing them leads to agents that "act" by emitting JSON nobody executes, or answers nobody can parse.

**Q: What breaks when you change the output schema in production?** Everything that stored or consumed the old shape: persisted JSON, downstream parsers, eval baselines, in-flight checkpoints carrying typed values. Treat the schema as a versioned API — additive nullable fields are safe, renames/removals need a new version and a drain period, and evals must be re-baselined because "correct" just changed definition.

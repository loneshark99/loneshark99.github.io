---
layout: post
title: "Designing a Distributed Virtual Waiting Room: Fair Queues, Admission, and Failure Safety"
description: "A detailed Cloudflare-like waiting-room design with six diagrams, covering flash crowds, queue fairness, rate versus occupancy, admission tokens and leases, multi-region quotas, scaling, and recovery."
date: 2026-12-06 14:40:00 -0800
categories: [system-design]
tags: [waiting-room, admission-control, cloudflare, rate-limiting, distributed-systems, system-design]
---

# Designing a Distributed Virtual Waiting Room

A concert sale opens. One million visitors arrive, but the booking application can safely serve only a bounded number at once.

Returning errors is a poor experience. Forwarding everyone can take down the application. A **virtual waiting room** holds excess visitors at the edge and admits them gradually, while preserving a fair and recoverable place in line.

**Yes, this is a complete system-design interview question.** The difficult part is not drawing a queue: it is defining fairness, controlling both inflow and occupancy, preventing bypass, and avoiding duplicate capacity during failures.

This article presents a proposed **Cloudflare-like design**, not a reconstruction of Cloudflare's implementation. Cloudflare's actual managed product and its documented settings are discussed separately near the end.

## 1. What the Waiting Room Guarantees

The room controls **entry to protected application routes**. It does not reserve seats, authorize a purchase, or guarantee that inventory will remain available when the visitor enters.

For inventory correctness, see [the Ticketmaster-style reservation design]({% post_url 2026-12-06-Ticketing-Reservations-Flash-Crowds-And-Payment-Sagas %}).

### Functional requirements

| Capability | Contract |
| --- | --- |
| Join | Create or recover one queue identity per room/session. |
| Wait | Display approximate position and estimated wait without loading the application. |
| Admission | Offer capacity, activate a permit, and let the visitor enter protected routes. |
| Re-entry | Reuse an unexpired permit without allocating another capacity slot. |
| Renewal and departure | Extend a bounded visit or stop renewal; reclaim capacity safely. |
| Scheduled sales | Support a pre-queue, a configured fairness policy, and explicit open/closed states. |
| Recovery | Preserve queue membership and prevent duplicated permits after retries or failover. |

### Non-functional goals

An illustrative room handles **one million waiting sessions**, with an application cap of **10,000 outstanding admission slots** and an activation ceiling of **1,000 new sessions/sec**.

Those numbers are test assumptions, not universal capacities. Queue wait is not application response latency: a waiting visitor can spend minutes or hours in line while the status endpoint remains fast.

The safety goals are:

```text
Outstanding capacity reservations <= configured allocation
No activation without an available rate permit
One live grant per room/session
No protected-origin bypass
No capacity reuse while an old permit can still be accepted
```

Availability is deliberately asymmetric. Serve a static waiting page during coordinator trouble, but **stop issuing new admission when capacity ownership is uncertain**.

## 2. Architecture and Ownership

<div class="architecture-diagram" role="region" aria-label="Virtual waiting-room architecture showing edge enforcement, static pages, queue and admission APIs, durable state, capacity controller, signing keys, and protected origin" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    VISITOR["Browser / mobile visitor"]
    EDGE["Edge gate<br/>Route policy, identity, permit validation"]
    PAGE["CDN waiting page<br/>Static assets, countdown, accessibility"]
    STATUS["Queue status API<br/>Cached position bands and session state"]
    JOIN["Join / claim / renew service<br/>Idempotent session operations"]
    QUEUE["Durable queue state<br/>Room epoch, fairness key, queue identity"]
    ADMIT["Admission coordinator<br/>Offers, active grants, capacity and rate"]
    LEDGER["Strongly consistent grant ledger<br/>Owner epochs and expiry bounds"]
    CONTROL["Capacity controller<br/>Health feedback and regional budgets"]
    KEYS["Signing keys and policy distribution"]
    ORIGIN["Protected application<br/>Independent request / concurrency limits"]
    HEALTH["Application telemetry<br/>Latency, errors, pool and queue pressure"]
    VISITOR --> EDGE
    EDGE -->|"Not admitted"| PAGE
    PAGE --> STATUS
    PAGE --> JOIN
    STATUS -->|"Read-only projections"| QUEUE
    JOIN --> QUEUE
    JOIN --> ADMIT
    ADMIT --> LEDGER
    CONTROL --> ADMIT
    KEYS --> EDGE
    KEYS --> JOIN
    EDGE -->|"Valid scoped permit"| ORIGIN
    ORIGIN --> HEALTH --> CONTROL

    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef service fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef authority fill:#fef3c7,stroke:#d97706,color:#78350f
    class VISITOR,EDGE,PAGE,ORIGIN edge
    class STATUS,JOIN,CONTROL,HEALTH,KEYS service
    class QUEUE,ADMIT,LEDGER authority
```

</div>

*Diagram 1: Waiting traffic remains outside the application. Admission state, not a status-page estimate, owns permission to enter.*

### Separate the control plane from the data plane

The **control plane** configures protected routes, room epochs, fairness policy, capacity, rate limits, signing keys, and health thresholds.

The **data plane** joins sessions, offers capacity, activates/renews grants, validates requests, and serves waiting pages.

Use an authoritative transactional or consensus-backed store for admission. Redis can serve queue indexes and projections, but asynchronous Redis replication alone must not silently recreate lost grants after failover.

The edge should validate normal admission locally where the lease model permits it. Do not make every asset request call a global database.

Protect all relevant APIs as well as HTML pages. Keep the origin reachable only through trusted gateways, using network restrictions and authenticated origin connections. A publicly accessible origin IP can defeat the entire room.

## 3. Two Limits: Admission Rate and Occupancy

Rate limiting alone is insufficient.

| Limit | Question answered |
| --- | --- |
| **Activation rate** | How many new visits may begin during an interval? |
| **Occupancy allocation** | How many admission grants may remain outstanding? |
| **Request rate/concurrency** | How much work can admitted visitors generate at the origin? |

If the application allocation is 10,000 and 9,500 grants are already outstanding, only **500 more slots** are available, even if the rate bucket permits 1,000 activations.

Count offers as reserved capacity before the visitor accepts:

```text
C_used = OFFERED + ACTIVE + DRAINING grants not yet safely reclaimed
C_free = max(0, C_allocated - C_used)
```

A token bucket controls activation:

```text
tokens = min(burst_limit, previous_tokens + rate x elapsed_time)

Activate one offered session only if:
  offer is valid
  AND one rate token is available
  AND its capacity reservation is still owned
```

Offers may be paced using projected rate availability, but **consume/check the actual rate token at activation**. Otherwise, hundreds of visitors can accept old offers simultaneously and bypass the intended inflow limit.

Activation does not allocate occupancy a second time: it converts an existing offered slot into an active slot.

### Occupancy often dominates

With 10,000 active visits and an average visit duration of 120 seconds:

```text
Sustainable steady-state admission ~= 10,000 / 120
                                  ~= 83 sessions/sec
```

That is far below the configured 1,000/sec ceiling. The rate ceiling mainly shapes initial bursts; departures determine steady-state throughput.

This Little's-law-style estimate assumes stable conditions. It is not a guarantee for a flash sale.

An admitted session can generate many requests, open multiple tabs, or launch expensive searches. Keep independent per-session request limits and origin concurrency protection. A waiting room is not a substitute for those safeguards.

## 4. Queue Identity and Fairness

### Durable membership

On first join, create an opaque session identity and a queue entry scoped to:

```text
room_id + sale_epoch + session_id
```

Repeated joins from the same session recover the same entry. Multiple browser tabs should not create multiple positions.

Where the product requires one position per authenticated account, enforce that rule server-side. Anonymous cookies identify browser sessions, not unique humans. An IP address is a weak identity because users share NATs and bots change networks.

### FIFO: define the ordering boundary

A strict proposed FIFO policy orders by **durably assigned server-side join order**, not by client timestamps or an unknowable global "first click."

An authoritative sequencer can assign a monotonic ticket as joins are committed. A single sequencer is a throughput/availability trade-off; batching amortizes work but does not eliminate that serialization point.

Here, FIFO governs **offer selection**. Claim completion and the first origin request can still occur out of order because visitors respond at different speeds. Requiring strict activation order adds head-of-line blocking and needs its own timeout/skip policy.

Do not issue uncommitted ticket ranges and then skip their gaps during failover. Unused ranges and incomplete batches need an explicit recovery policy.

### Randomized pre-queue

For a scheduled sale, another policy is:

```text
Before opening:
  accept eligible pre-queue sessions
At opening:
  assign a durable random ordering to that cohort
After opening:
  append later arrivals under the declared policy
```

This gives early arrivals an equal chance within the cohort, instead of rewarding millisecond network proximity.

Use a committed random seed and deterministic ranking where appropriate; clients must not be able to choose identities repeatedly until they get a favorable rank. Freeze eligibility before revealing or using the ordering.

This fixed pre-queue lottery differs from continuously selecting random visitors whenever capacity opens.

### Practical fairness versus strict global FIFO

At large scale, time cohorts or per-region fair queues can reduce coordination. They are useful, but **they do not promise exact global FIFO**.

Publish the policy: strict commit order, FIFO cohorts, randomized pre-queue, or weighted regional fairness. Do not silently replace one during an active sale.

Cancelled and inactive sessions can be skipped after a documented grace period. A temporary network interruption should not immediately erase a visitor's place.

## 5. Data Model and APIs

A logical model is more important than a particular database product:

| Record | Essential fields |
| --- | --- |
| **Room policy** | Room/sale epoch, routes, fairness mode, capacity, activation rate/burst, renewal policy, open/closed state. |
| **Queue entry** | Session identity, fairness key, join timestamp, last-seen time, state, idempotency identity. |
| **Admission grant** | Grant ID, session, owner region/epoch, state, offer expiry, active expiry, latest token expiry, reclaim state. |
| **Capacity allocation** | Global/region budget ID, owner epoch, slot allocation, rate/burst allocation, validity bound. |
| **Status projection** | Queue counts, processed frontier/cohort bands, admission rate estimate, snapshot version. |

The critical uniqueness rule is **one live grant per room/epoch/session**. A grant ID also identifies retries, renewals, and reclamation.

Suggested APIs:

```http
POST /v1/rooms/{room_id}/join
GET  /v1/rooms/{room_id}/status
POST /v1/rooms/{room_id}/claim
POST /v1/rooms/{room_id}/renew
POST /v1/rooms/{room_id}/leave
```

`join`, `claim`, `renew`, and `leave` are idempotent session operations with CSRF protection or the native-client equivalent. Do not expose raw session credentials in URLs.

An illustrative status response is:

```json
{
  "state": "WAITING",
  "position_band": {"min": 4100, "max": 4400},
  "estimated_wait_seconds": {"min": 45, "max": 90},
  "retry_after_seconds": 15,
  "snapshot_version": 1284
}
```

These are estimates, not a promise of position 4,200 or admission in exactly 60 seconds. Return explicit `OFFERED`, `ACTIVE`, `CLOSED`, or recovery states when applicable.

Queue identity, offer credentials, and origin admission tokens are **different credentials**. A queue cookie must not grant origin access.

## 6. End-to-End Join, Offer, and Claim Flow

<div class="architecture-diagram" role="region" aria-label="Visitor request flow joins a durable queue, polls cached status, receives a capacity offer, activates it atomically, and retries the protected route" tabindex="0" markdown="1">

```mermaid
%%{init: {"sequence": {"useMaxWidth": false}}}%%
sequenceDiagram
    participant V as Visitor
    participant E as Edge Gate
    participant Q as Queue Service
    participant A as Admission Authority
    participant O as Origin
    V->>E: Request protected event page
    E-->>V: Static waiting page, no origin access
    V->>Q: Idempotent join for room and session
    Q-->>V: Durable queue receipt
    V->>Q: Jittered status poll
    Q-->>V: Position band and retry interval
    A->>A: Select eligible session and reserve OFFERED slot
    V->>Q: Next status poll
    Q-->>V: Short-lived offer credential
    V->>A: Claim offer
    A->>A: Check ownership and activation rate, commit ACTIVE grant
    A-->>V: Signed admission token with stored expiry
    V->>E: Retry protected request with admission
    E->>E: Validate scope, identity, epoch and expiry
    E->>O: Forward under request/concurrency limits
    O-->>V: Application response through edge
```

</div>

*Diagram 2: Status polling discovers admission; it does not allocate a slot on every refresh.*

### Offer and activation are distinct

The scheduler selects an eligible queue entry and atomically:

```text
Reserve one available capacity slot
Create OFFERED grant with a short acceptance deadline
Mark the queue entry offered
```

If the visitor does not claim, the offer expires and the capacity is reclaimed. Requeue/skip behavior follows the documented grace policy.

For a baseline implementation, place grant creation, capacity changes, and queue-state transition in one bounded transaction. At larger scale, use a durable grant authority plus replayable queue projection updates; a non-atomic dequeue must not lose a visitor or grant a second slot.

### Atomic activation sketch

```text
activate_offer(room, session, grant_id):
  begin serializable transaction, or use one fenced authoritative actor

  load grant and validate room, session, epoch
  if grant is already ACTIVE:
    return its existing stored token claims

  reject expired, reclaimed, or wrong-owner offers
  refill the activation token bucket using authoritative elapsed time
  if no activation token is available:
    return a bounded retry while offer remains valid

  consume one activation token
  convert OFFERED -> ACTIVE without incrementing capacity again
  store fixed token expiry, visit limit, and grant identity
  commit

  sign those committed claims
  return token
```

Signing occurs after the grant is durably accepted. If the response is lost, retrying the same claim signs/returns the same grant and expiry rather than allocating another slot.

A worker that crashes after reserving an offer leaves durable state for expiry/reconciliation. It does not create free capacity by disappearing.

## 7. Admission Tokens and Edge Enforcement

An example signed token contains:

```json
{
  "iss": "waiting-room-authority",
  "aud": "protected-event-application",
  "room_id": "concert-sale",
  "sale_epoch": 7,
  "grant_id": "opaque-grant-id",
  "session_id": "opaque-session-id",
  "owner_region": "region-a",
  "owner_epoch": 12,
  "iat": 1796600000,
  "exp": 1796600060
}
```

The times are illustrative Unix timestamps. Ed25519/JWT is one implementation choice; encrypted authenticated cookies or opaque server-validated permits are alternatives.

At the edge, validate signature, allowed algorithm, issuer, audience, protected room/route, session binding, owner/sale policy, and expiry with a defined clock-skew allowance.

Never choose an arbitrary signature algorithm from untrusted token content. Distribute verification keys before issuing with a new key ID, and retain old verification keys for the valid-token overlap.

Use secure cookie settings where applicable: HTTPS, `HttpOnly`, suitable `SameSite`, and appropriately narrow domain/path scope. Native clients need equivalent credential storage and transport.

A signature prevents tampering, **not sharing**. Session/account binding and limits on concurrent work are still needed. An anonymous bearer cookie can be copied; do not claim it proves a unique human.

Direct booking APIs, alternate hostnames, mobile APIs, and WebSocket upgrades must enforce the same room policy. Expensive operations cannot bypass admission by changing URL casing or using an unprotected route.

## 8. Leases, Renewal, and Safe Capacity Reclamation

<div class="architecture-diagram" role="region" aria-label="Admission lifecycle from waiting through offered and active to draining and safe reclamation, including expiry and renewal" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    W["WAITING<br/>No application permit"]
    F["OFFERED<br/>Capacity reserved, claim deadline"]
    A["ACTIVE<br/>Signed permit and bounded expiry"]
    D["DRAINING<br/>No renewal, old permit may remain valid"]
    R["RECLAIMED<br/>Old access no longer accepted"]
    W -->|"Reserve capacity"| F
    F -->|"Rate-checked claim"| A
    F -->|"Unclaimed offer expires"| R
    A -->|"Renew within hard visit limit"| A
    A -->|"Leave, limit, or revocation policy"| D
    D -->|"Acceptance window and clock guard end"| R
    R -->|"Rejoin under published policy"| W

    classDef waiting fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef reserved fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef free fill:#dcfce7,stroke:#16a34a,color:#14532d
    class W waiting
    class F,A,D reserved
    class R free
```

</div>

*Diagram 3: A visitor leaving does not instantly make a locally validated token unusable. Reclamation must respect that acceptance window.*

Use short active permits, for example **60 seconds**, with bounded renewals and a declared maximum visit duration. These values are proposed design choices, not Cloudflare defaults.

Renew the same grant; do not increment occupancy. Record the new maximum token expiry durably **before** issuing its token.

Browser close and disconnect signals are unreliable. An explicit `leave` can stop renewal, but must not automatically make a reusable slot available while the old token still passes local validation.

### The dangerous early-release bug

```text
Visitor A leaves
Coordinator decrements occupancy
Visitor B receives that slot
A's old signed token remains valid at an edge
Both can access the application
```

For local/stateless edge validation, conservatively reclaim only after **the latest issued token's acceptance deadline plus the defined clock guard**.

If immediate revocation is required, add an enforcement mechanism that makes every relevant edge reject the grant before reusing its capacity. A loosely replicated denylist with unspecified propagation delay is not that guarantee.

Track reclamation idempotently so a timer and a retry cannot decrement occupancy twice.

### Long-lived work also needs a policy

A WebSocket accepted before permit expiry can stay open afterward. Close/revalidate it at the permitted lease boundary, or account for it under a separate connection allocation.

An HTTP request already in flight does not disappear when its token expires. Origin concurrency limits, deadlines, and draining behavior handle that work separately.

Preserve a durable seat hold independently from waiting-room admission. Allowing a bounded authenticated receipt/payment-status endpoint is a possible product policy; do not exempt expensive reservation writes merely because a user once entered the room.

## 9. Multi-Region Capacity Without Double Admission

<div class="architecture-diagram" role="region" aria-label="Global capacity allocator grants bounded slot, rate, and burst budgets to regional authorities, with safety headroom and fenced ownership" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    ROOT["Global allocator<br/>10,000 slots, 1,000 activations/sec<br/>Bounded total burst budget"]
    A["Region A<br/>4,000 slots, 400/sec<br/>Fenced regional allocation"]
    B["Region B<br/>3,000 slots, 300/sec<br/>Fenced regional allocation"]
    C["Region C<br/>2,000 slots, 200/sec<br/>Fenced regional allocation"]
    SPARE["Unallocated headroom<br/>1,000 slots, 100/sec"]
    EA["Regional edge gates and grants"]
    EB["Regional edge gates and grants"]
    EC["Regional edge gates and grants"]
    ROOT --> A --> EA
    ROOT --> B --> EB
    ROOT --> C --> EC
    ROOT --> SPARE

    classDef root fill:#0f172a,stroke:#0f172a,color:#ffffff
    classDef budget fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class ROOT root
    class A,B,C,SPARE budget
    class EA,EB,EC edge
```

</div>

*Diagram 4: Regions spend distinct rights. They must not each independently admit the global maximum.*

Allocate slots, rate, and burst rights:

```text
sum(regional slot allocations) <= global slot allocation
sum(regional activation rates) <= global activation rate
sum(regional burst allowances) <= global burst allowance
```

The example leaves headroom instead of distributing every right. Rights transfers must be fenced and durably recorded.

Separate **global fair selection** from **regional execution**. A FIFO scheduler can assign the next eligible sessions to regional capacity; independent regional queues provide only the declared regional/cohort fairness.

### What happens during a partition?

A region may continue only within its existing valid allocation and owned grant ledger. It cannot invent additional slots because the global coordinator is unreachable.

New visitor token expiries must not outlive the regional allocation's permitted enforcement window. If the allocation cannot be renewed, stop granting/renewing access in time.

The global allocator must not reassign regional rights while old visitor tokens or permitted connections can still use them. Wait for their acceptance windows to end or complete a proven revocation/fencing protocol.

A stale controller's write must be rejected by the authority; merely putting an epoch in a token is insufficient if edges still accept it under old policy.

After failover, the new regional leader recovers the outstanding grant ledger. Counting every old grant as free would duplicate admission.

Strict bounds require assumptions about maximum clock error and enforcement. If those assumptions fail, halt new allocation and recover rather than treating timestamps as infallible.

## 10. Feedback Control: Protect the Origin, Not a Static Number

<div class="architecture-diagram" role="region" aria-label="Capacity control loop reads origin health, reduces or cautiously increases admission budgets, and prevents queued demand from overwhelming the application" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    QUEUE["Waiting demand"]
    ADMIT["Admission controller<br/>Slot allocation and activation rate"]
    ORIGIN["Application"]
    METRICS["Latency, errors, in-flight work<br/>DB pool, lock waits, downstream health"]
    POLICY["Smoothed health policy<br/>Fast decrease, cautious increase"]
    QUEUE --> ADMIT --> ORIGIN --> METRICS --> POLICY
    POLICY -->|"Update admission budgets"| ADMIT

    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef control fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef health fill:#dcfce7,stroke:#16a34a,color:#14532d
    class QUEUE,ORIGIN edge
    class ADMIT,POLICY control
    class METRICS health
```

</div>

*Diagram 5: The room meters offered work using downstream health, while the application retains independent overload protection.*

Observe p95/p99 latency, errors/timeouts, origin concurrency, database pool saturation, lock waits, queue length, and relevant dependencies such as payment providers.

Use smoothed windows, hysteresis, and cooldowns. A simple starting strategy is **multiplicative decrease on overload and cautious additive increase during sustained health**.

Avoid oscillation: admitting aggressively, observing a delayed latency spike, stopping everything, then immediately repeating the burst.

Stale or missing telemetry should trigger a conservative policy. It is not evidence that the application is idle.

If capacity is reduced below current outstanding grants, do not rewrite history by decrementing their count. Stop offering new slots, tighten activation, and let grants drain or revoke them safely.

Different rooms can target the same database. Enforce a **parent application budget** so ten independently healthy room limits do not collectively overwhelm one origin.

## 11. Scaling the Waiting Side to a Million Visitors

The waiting page must be cheaper than the protected application.

### Polling math

For one million visitors polling every 10 seconds:

```text
1,000,000 / 10 = 100,000 status requests/sec
100,000 x 1 KB response ~= 100 MB/sec payload
```

That excludes HTTP/TLS overhead. Re-serving a large HTML page on each poll wastes substantially more bandwidth.

Serve static assets from CDN. Use small JSON status responses, adaptive intervals, and jitter. SSE is possible, but a million persistent SSE connections also require deliberate resource planning.

### Do not scan the queue per poll

Maintain coarse queue frontiers, cohort counters, and admission-rate snapshots. Derive approximate position bands from these projections instead of computing every exact rank at a global leader.

Cache public/cohort aggregates separately from private session state. Personalized responses and admission tokens must not be cached under a shared key that can leak another visitor's grant.

Offer discovery may use a lightweight grant lookup or a short-lived private edge cache. The **claim transaction** always validates authoritative state, so stale status cannot admit someone.

### Queue storage and sharding

A nominal 300-byte record for one million visitors is about **300 MB of logical payload**, before indexes, replication, allocator overhead, and receipts.

Shard waiting entries by cohort or session, while keeping admission rights authoritative. Joins/status traffic are different from the comparatively smaller grant-activation workload.

For strict FIFO, merge shard heads under one ordering authority and stop rather than skipping an unavailable earlier shard without a declared policy. Cohort/randomized modes can trade exact ordering for scale.

Use idempotent replay to reconcile queue projections with durable grants. A cache failover may briefly make a displayed position less accurate; it must not create extra capacity.

Monitor join throughput too. An admission gate does not make one million durable queue writes instantaneous; throttle abusive joins and serve a recoverable edge page if joining is temporarily delayed.

## 12. Wait-Time Estimation

For stable effective admission:

```text
Estimated wait ~= eligible visitors ahead / effective admissions per second
```

The denominator should reflect actual activation and occupancy-driven turnover, not merely the configured rate ceiling.

For 4,200 visitors ahead at an effective 80/sec, the rough estimate is **52.5 seconds**. A change in visit duration, an outage, abandoned offers, or an admission pause changes that estimate.

Show a range and explain uncertainty. During a pause, say admission is paused instead of showing a countdown that cannot be honored.

Random selection has no fixed FIFO position. A randomized pre-queue with a frozen ordering can have a meaningful position after ranking; a continuously random queue needs a different estimate.

If an event sells out, transition to an explicit sold-out/closed experience. Do not keep promising admission as though waiting guarantees a ticket.

## 13. Failure Recovery and Security Boundaries

<div class="architecture-diagram" role="region" aria-label="Recovery flow preserves existing queue identities and grants, pauses uncertain admission, rebuilds projections, and resumes under fenced capacity" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    FAIL["Coordinator or region fails"]
    PAGE["Keep static waiting page available"]
    STOP["Pause uncertain new grants<br/>Honor only valid owned permits under policy"]
    RECOVER["Recover durable queue and grant ledger"]
    FENCE["Fence old owner<br/>Reconcile outstanding tokens and allocations"]
    CACHE["Rebuild status projections"]
    RESUME["Resume measured admission<br/>Same queue/grant identity on retries"]
    FAIL --> PAGE
    FAIL --> STOP --> RECOVER --> FENCE --> CACHE --> RESUME

    classDef failure fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef recovery fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef success fill:#dcfce7,stroke:#16a34a,color:#14532d
    class FAIL,STOP failure
    class PAGE,RECOVER,FENCE,CACHE recovery
    class RESUME success
```

</div>

*Diagram 6: Recovery preserves owned rights instead of assuming every disappeared worker released its visitors.*

| Scenario | Required behavior |
| --- | --- |
| Visitor refreshes or opens another tab | Recover the existing queue entry/grant, not another position or slot. |
| Claim response is lost | Retry the same grant; return its committed state and token expiry. |
| Offer expires | Reclaim once, then apply the declared requeue/grace policy. |
| Status cache fails | Serve less precise status or rebuild; do not mint grants from missing counters. |
| Admission store is unavailable | Serve the waiting page and stop uncertain activation/renewal. |
| Regional controller partitions | Spend only valid owned rights; do not reclaim them globally too early. |
| Origin overloads | Reduce/pause new admission and enforce origin request/concurrency limits. |
| Signing key rotates | Verify overlapping valid keys; refuse unknown/untrusted keys rather than bypassing checks. |
| Sales policy changes | Version the room and announce the effect on existing positions/grants. |

Bot defense requires layered controls: account/session purchase limits, challenge/risk signals, join throttling, signed state, and monitoring for session farming.

Do not log complete cookies or admission tokens. Queue identity and browsing telemetry still need retention limits and privacy controls.

Administrative bypasses must be authenticated, audited, scoped, and separately budgeted. "Known users" is not a reason to expose an unrestricted origin path.

## 14. What Cloudflare Actually Provides

[Cloudflare Waiting Room](https://developers.cloudflare.com/waiting-room/) is a managed edge product. Its public documentation describes:

- **Total active users** and **new users per minute** as separate controls.
- Session duration/re-entry behavior and configurable renewal features.
- FIFO and other queue methods depending on the plan.
- Scheduled events, waiting-room routes, branded pages, and JSON responses.
- A required protected hostname/path setup through Cloudflare's proxy/CDN.

Cloudflare documents an encrypted `__cfwaitingroom` cookie for queue/session tracking. Its FIFO documentation describes arrival timestamps and grouped wait-time estimation.

Those details should not be confused with the proposed grant ledger, Ed25519 tokens, regional rights protocol, or 60-second leases in this article. Those are **design choices for the system we are designing**, not claims about Cloudflare internals.

Using a managed product replaces much of the queue/edge implementation, but you still need correct route coverage, origin protection, application limits, and inventory transactions.

## 15. Interview Trade-Offs and Validation

The most useful discussion is not "Redis or Kafka?" It is:

| Decision | Trade-off |
| --- | --- |
| Strict global FIFO | Stronger fairness definition, more coordination and head-of-line sensitivity. |
| Cohort/randomized fairness | Better scale or equitable pre-sale selection, different position semantics. |
| Local signed-permit validation | Fast edge path, but safe reclamation must respect token acceptance windows. |
| Online grant checks | Stronger immediate control, additional latency/availability dependency. |
| Regional rights allocation | Lower coordination per request, stranded capacity and careful failover. |
| Short leases | Faster reclamation, higher renewal traffic and interruption sensitivity. |
| Long leases | Less renewal overhead, slower recovery of inactive capacity. |

Validate with fault injection, not only a load test:

```text
Million-session status load -> no origin/database poll amplification
Concurrent joins from one session -> one queue identity
Repeated/lost claim response -> one grant and one capacity reservation
Simultaneous offer acceptance -> activation rate remains bounded
Duplicate expiry/reclaim workers -> capacity decremented once
Leave followed by old-token replay -> slot not reused too early
Regional partition and failover -> old and new owners cannot duplicate rights
Clock skew near expiry -> acceptance/reclamation obey the documented guard
Permit expires on WebSocket -> connection policy remains bounded
Multiple rooms share one origin -> parent capacity budget is respected
Private status caching -> no cross-session token or identity leakage
```

Track offered/active/draining grants, actual activations, outstanding regional rights, expired offers, renewal/reclaim lag, queue age, estimate error, status load, origin latency, and fairness outcomes.

**A good waiting room is an admission protocol, not just a queue page: it preserves a trustworthy place in line, owns bounded capacity, and fails safely when the authority behind that capacity is uncertain.**

## References

- [Cloudflare Waiting Room overview](https://developers.cloudflare.com/waiting-room/)
- [Cloudflare configuration settings](https://developers.cloudflare.com/waiting-room/reference/configuration-settings/)
- [Cloudflare queueing methods](https://developers.cloudflare.com/waiting-room/reference/queueing-methods/)
- [Cloudflare waiting-room cookies](https://developers.cloudflare.com/waiting-room/reference/waiting-room-cookie/)
- [Redis sorted sets](https://redis.io/docs/latest/develop/data-types/sorted-sets/)

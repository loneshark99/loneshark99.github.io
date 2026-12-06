---
layout: post
title: "Ticketmaster-Style System Design: Seat Reservations, Flash Crowds, and Payment Sagas"
description: "A complete ticketing-system design with six diagrams: waiting-room admission, atomic multi-seat holds, database invariants, payment races and refunds, general-admission inventory, and failure recovery."
date: 2026-12-06 14:20:00 -0800
categories: [system-design]
tags: [ticketing, reservations, concurrency, payments, postgresql, redis, system-design]
---

# Ticketmaster-Style System Design: Reservations Without Double Booking

A popular concert goes on sale at 10:00 AM. A million fans and automated bots compete for 50,000 seats. Everyone sees a seating map; only a small fraction can win a reservation.

This is the **high-contention transactions and payments** archetype: correctness at the inventory boundary matters more than accepting every request. The hard problem is coordinating admission, temporary ownership, payments, expiration, retries, and recovery without selling the same seat twice.

This is an illustrative Ticketmaster-like design based on the supplied blueprint, not Ticketmaster's verified implementation. Capacity figures and SLAs are planning assumptions.

**Core rule: the relational database is the authority for inventory. Redis accelerates admission and contention filtering; a Redis lease is not a confirmed reservation.**

## 1. Requirements, Scope, and Capacity

### Functional requirements

| Capability | Contract |
| --- | --- |
| Search and browse | Find events by venue, date, and performer; view a seating chart and an approximate availability projection. |
| Temporary hold | Atomically reserve **up to four seats** for a **10-minute** checkout window. All requested seats are held, or none are. |
| Checkout | Charge or authorize payment through a PSP, then confirm seats only while the reservation still owns them under the deadline policy. |
| Expiration | Abandoned or failed holds become eligible for release; a durable worker releases ownership safely. |
| Confirmation | Produce a durable booking and tickets; retries cannot create duplicate purchases. |
| Recovery | Reconcile ambiguous payments, late webhooks, stale caches, and failed event delivery. |

This article uses a **strict deadline**: an unresolved payment does not extend the hold past its expiry. A successful payment finalized too late may require a refund. Extending a hold for payment authentication is another possible product policy, but it must be explicit and durable.

### Non-functional goals

The supplied targets are **below 100 ms p99 for browse/seating reads** and **below 200 ms p99 for hold creation after admission**, with **one million concurrent users** at an event drop. The broader stress scenario can reach ten million arrivals; a later failure example uses five million.

Queue wait is separate from API latency. A user may wait minutes before being allowed to attempt a hold.

For reservations, fail closed when the authoritative database/ownership cannot be established. Event search and cached maps can remain available with stale data. This is a consistency-versus-availability decision for specific operations, not a promise that the entire system is uniformly CP or that payments are globally atomic.

### Bound arrival rate to measured capacity

The supplied **5,000-10,000 writes/sec** database range is an illustrative test result to validate, not a universal PostgreSQL/MySQL ceiling. Hardware, transaction size, indexes, replication, lock contention, and hot-seat distribution change capacity.

Similarly, **5,000 admitted users/sec is not 5,000 database writes/sec**. One session may create multiple attempts, a four-seat transaction, payment-state updates, and an outbox event.

```text
Database demand
  ~= admitted sessions/sec
     x inventory attempts/session
     x transactional work/attempt
     + payment, expiry, and reconciliation work
```

Size admission from measured sustainable transactions, in-flight work, and queue delay, with headroom. Never send one million simultaneous inventory transactions directly into a database connection pool.

Row locks are not inherently wrong: **short, bounded row locks are useful**. Unbounded waiters, inconsistent lock order, and holding transactions open during payment calls create the danger.

## 2. Architecture: Four Tiers and a Durable Payment Saga

<div class="architecture-diagram" role="region" aria-label="Ticketing architecture with waiting room, gateway, cached catalog, Redis contention filter, authoritative database, expiry worker, outbox, and payment saga" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    USERS["1M concurrent fans and bots"]
    EDGE["1. Edge and virtual waiting room<br/>Cloudflare / Queue-it-style admission<br/>Bot checks, CDN, signed tokens"]
    API["2. API gateway - Kong / Envoy<br/>Validate admission and session<br/>Token buckets and bounded concurrency"]
    READ["Catalog and seating read service"]
    CACHE["Static seat layout CDN<br/>Redis availability projection / read replicas"]
    BOOK["Booking and reservation service"]
    REDIS["3. Redis contention filter<br/>Optional short per-seat leases"]
    DB["4. Authoritative ACID store<br/>PostgreSQL or distributed SQL<br/>Seats, holds, bookings, payment records"]
    EXPIRY["Expiry and reconciliation workers"]
    OUTBOX["Transactional outbox relay<br/>Debezium CDC or polling"]
    BUS["Kafka event broker"]
    SAGA["Durable payment saga orchestrator"]
    PSP["Stripe / banks / other PSP"]
    DELIVERY["Ticket issuance, email, seat-map updates"]
    USERS --> EDGE --> API
    API --> READ --> CACHE
    API --> BOOK
    BOOK -->|"Optional fast contention rejection"| REDIS
    BOOK -->|"Synchronous reservation transaction"| DB
    EXPIRY -->|"Conditional release / repair"| DB
    DB --> OUTBOX --> BUS
    BUS --> SAGA
    SAGA <-->|"Idempotent calls and verified webhooks"| PSP
    SAGA -->|"Durable outcomes and confirmation"| DB
    BUS --> DELIVERY
    DELIVERY --> CACHE

    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef service fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef data fill:#fef3c7,stroke:#d97706,color:#78350f
    class USERS,EDGE,API edge
    class READ,BOOK,EXPIRY,OUTBOX,SAGA,DELIVERY service
    class CACHE,REDIS,DB,BUS,PSP data
```

</div>

*Diagram 1: Admission shields the authoritative write path. Payment and notifications run outside inventory transactions.*

### What each part owns

The **edge** handles bot controls such as Turnstile/CAPTCHA, static map caching, and the waiting room. Bot checks reduce abuse; they do not prove a purchaser is human or guarantee fairness.

The **API gateway** validates the signed admission token, authenticated identity, event scope, and expiry. A distributed token bucket, potentially implemented with Redis Lua, limits request rate. A separate concurrency limit prevents too many admitted operations from sitting in flight.

The **read service** serves immutable venue geometry from CDN and a versioned seat-state projection from Redis/read replicas. Stale projections are acceptable if the reservation transaction rejects unavailable seats.

The **booking service** enforces price, purchase limits, ownership, idempotency, and atomic inventory transitions.

The **database** owns holds and sales. The **saga** owns payment progress and compensation. An **outbox** makes committed changes reliably publishable; downstream ticket/email consumers are idempotent.

## 3. Flow A: Traffic Smoothing and the Virtual Waiting Room

<div class="architecture-diagram" role="region" aria-label="Waiting room assigns queue order, reports status, drains according to capacity, and issues scoped signed admission tokens" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    ARRIVE["Fans arrive at 10:00 AM"]
    QUEUE["Edge waiting room<br/>Server-assigned queue order"]
    STATUS["HTTP 200 queue page<br/>Polling / SSE: position and estimated wait"]
    HEALTH["Capacity controller<br/>Database latency, lock waits, pool and PSP health"]
    DRAIN["Controlled admission<br/>Example ceiling: 5,000 sessions/sec, then tune"]
    TOKEN["Mint signed admission JWT<br/>User/session, event, expiry, token ID"]
    APP["Client enters booking app<br/>Gateway validates token on protected writes"]
    ARRIVE --> QUEUE
    QUEUE --> STATUS
    QUEUE --> DRAIN
    HEALTH --> DRAIN
    DRAIN --> TOKEN --> APP

    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef policy fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef success fill:#dcfce7,stroke:#16a34a,color:#14532d
    class ARRIVE,QUEUE,STATUS edge
    class HEALTH,DRAIN policy
    class TOKEN,APP success
```

</div>

*Diagram 2: A waiting room converts a flash crowd into bounded admission, not unlimited rights to reserve inventory.*

An illustrative queue uses a Redis sorted set:

```text
ZADD waiting_room:{event_id} server_assigned_sequence session_id
```

Use an atomic server-side sequence/tie-breaker if strict FIFO is required. A client timestamp or tied timestamp score does not establish strict arrival order. A randomized pre-queue is another fairness policy; do not call it FIFO.

Issue an Ed25519-signed JWT with an example 15-minute admission lifetime:

```text
sub/session_id, event_id, audience, issued_at, expires_at, jti
```

Bind the token to the authenticated session and event. Enforce purchase limits and replay policy server-side; a signed token can still be copied or reused unless those checks exist.

Polling/SSE also consumes resources. Use bounded polling frequency, jitter, edge caching where safe, and approximate position estimates.

The traffic burst is not necessarily a Poisson process. The useful property is a controller that reduces inflow as downstream latency and contention rise. If the booking database loses authority, stop admitting new holds.

## 4. Durable State Model and Invariants

Keep **inventory state**, **reservation state**, and **payment state** separate. A paid transaction may belong to an expired reservation and need compensation.

<div class="architecture-diagram" role="region" aria-label="Inventory state machine and separate payment state machine showing expiration, confirmation, unknown payments, and refunds" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    subgraph INVENTORY["Seat inventory"]
        A["AVAILABLE"]
        H["HELD<br/>Reservation owner and deadline"]
        B["BOOKED<br/>Permanent booking owner"]
        A -->|"Atomic hold"| H
        H -->|"Expire / cancel / final failure"| A
        H -->|"Owns seat, before deadline, payment verified"| B
    end
    subgraph PAYMENT["Payment attempt - independent state"]
        R["REQUESTED"]
        U["UNKNOWN"]
        S["SUCCEEDED"]
        F["FAILED"]
        RP["REFUND_PENDING"]
        RF["REFUNDED"]
        R -->|"Timeout / ambiguous response"| U
        R --> S
        R --> F
        U -->|"Webhook / reconciliation"| S
        U -->|"Verified final outcome"| F
        S -->|"Inventory cannot be confirmed"| RP
        RP -->|"Verified refund outcome"| RF
    end

    classDef available fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef pending fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef final fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class A available
    class H,R,U,RP pending
    class B,S,F,RF final
```

</div>

*Diagram 3: Payment success does not automatically imply seat ownership. That distinction makes late-payment compensation possible.*

The required invariants are:

- One authoritative inventory row per `(event_id, seat_id)`.
- A `HELD` seat names its reservation; an `AVAILABLE` seat has no owner.
- A confirmed multi-seat reservation owns **all** requested seats.
- One permanent sale per seat in this scope; cancellation/refund does not silently resell it.
- Scoped idempotency keys cannot represent two different requests.
- A payment provider operation is identified and reconciled durably.
- Posted ledger entries balance **per journal and currency**.

### PostgreSQL schema

This core schema makes the ownership and status columns used in the flows explicit. It is not a complete production migration: grants, stored transition procedures, ledger-balance enforcement, and operational indexes need implementation.

```sql
CREATE TABLE events (
    event_id UUID PRIMARY KEY,
    venue_id UUID NOT NULL,
    title VARCHAR(255) NOT NULL,
    event_time TIMESTAMPTZ NOT NULL,
    currency CHAR(3) NOT NULL,
    total_seats INT NOT NULL CHECK (total_seats >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE reservations (
    reservation_id UUID PRIMARY KEY,
    event_id UUID NOT NULL REFERENCES events(event_id),
    user_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (
        status IN ('ACTIVE', 'PAYMENT_PENDING', 'CONFIRMED',
                   'EXPIRED', 'CANCELLED')
    ),
    hold_expires_at TIMESTAMPTZ NOT NULL,
    total_cents BIGINT NOT NULL CHECK (total_cents >= 0),
    currency CHAR(3) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (event_id, reservation_id)
);

CREATE TABLE seats (
    event_id UUID NOT NULL REFERENCES events(event_id),
    seat_id UUID NOT NULL,
    section VARCHAR(32) NOT NULL,
    row_num VARCHAR(16) NOT NULL,
    seat_num VARCHAR(16) NOT NULL,
    price_cents BIGINT NOT NULL CHECK (price_cents >= 0),
    version BIGINT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'AVAILABLE'
        CHECK (status IN ('AVAILABLE', 'HELD', 'BOOKED')),
    reservation_id UUID,
    PRIMARY KEY (event_id, seat_id),
    UNIQUE (event_id, section, row_num, seat_num),
    FOREIGN KEY (event_id, reservation_id)
        REFERENCES reservations(event_id, reservation_id),
    CHECK (
        (status = 'AVAILABLE' AND reservation_id IS NULL)
        OR (status IN ('HELD', 'BOOKED') AND reservation_id IS NOT NULL)
    )
);

CREATE INDEX idx_seats_event_status ON seats(event_id, status);
CREATE INDEX idx_reservations_expiry ON reservations(hold_expires_at)
    WHERE status IN ('ACTIVE', 'PAYMENT_PENDING');

CREATE TABLE reservation_seats (
    reservation_id UUID NOT NULL,
    event_id UUID NOT NULL,
    seat_id UUID NOT NULL,
    price_cents BIGINT NOT NULL CHECK (price_cents >= 0),
    PRIMARY KEY (reservation_id, seat_id),
    FOREIGN KEY (event_id, reservation_id)
        REFERENCES reservations(event_id, reservation_id),
    FOREIGN KEY (event_id, seat_id) REFERENCES seats(event_id, seat_id)
);

CREATE TABLE booking_seats (
    event_id UUID NOT NULL,
    seat_id UUID NOT NULL,
    reservation_id UUID NOT NULL,
    PRIMARY KEY (event_id, seat_id),
    FOREIGN KEY (event_id, seat_id) REFERENCES seats(event_id, seat_id),
    FOREIGN KEY (event_id, reservation_id)
        REFERENCES reservations(event_id, reservation_id)
);

CREATE TABLE idempotency_records (
    user_id UUID NOT NULL,
    operation_scope TEXT NOT NULL,
    idempotency_key UUID NOT NULL,
    request_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETED')),
    reservation_id UUID REFERENCES reservations(reservation_id),
    response_status INT,
    response_body JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, operation_scope, idempotency_key)
);

CREATE TABLE payment_attempts (
    payment_attempt_id UUID PRIMARY KEY,
    reservation_id UUID NOT NULL REFERENCES reservations(reservation_id),
    provider TEXT NOT NULL,
    provider_operation_key TEXT NOT NULL UNIQUE,
    provider_payment_id TEXT,
    amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
    currency CHAR(3) NOT NULL,
    status TEXT NOT NULL CHECK (
        status IN ('REQUESTED', 'UNKNOWN', 'SUCCEEDED', 'FAILED',
                   'REFUND_PENDING', 'REFUNDED')
    ),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (provider, provider_payment_id)
);

CREATE TABLE financial_ledger (
    journal_id UUID NOT NULL,
    line_no INT NOT NULL,
    reservation_id UUID NOT NULL REFERENCES reservations(reservation_id),
    account_id UUID NOT NULL,
    currency CHAR(3) NOT NULL,
    amount_cents BIGINT NOT NULL,
    entry_type TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (journal_id, line_no)
);

CREATE TABLE outbox_events (
    outbox_event_id UUID PRIMARY KEY,
    aggregate_type TEXT NOT NULL,
    aggregate_id UUID NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

The ledger uses a signed debit/credit convention: every posted journal must sum to zero in one currency. The DDL does **not** enforce that cross-row invariant by itself. Enforce it through a controlled posting procedure/deferred database validation and prevent arbitrary direct writes. An unknown payment is a workflow state, not a posted financial fact.

The booking uniqueness constraint is a backstop, not the whole concurrency protocol. Restrict inventory writes to the validated transitions; arbitrary direct seat updates can violate cross-table business rules.

For sharded PostgreSQL, co-locate an event's reservation/inventory transaction or explicitly support distributed transactions. CockroachDB is an alternative with different isolation/retry behavior, not a drop-in implementation of the PostgreSQL SQL details.

## 5. Flow B: Atomic Temporary Seat Hold

<div class="architecture-diagram" role="region" aria-label="Reservation sequence shows optional Redis filtering followed by a synchronous all-or-nothing database hold before HTTP success" tabindex="0" markdown="1">

```mermaid
%%{init: {"sequence": {"useMaxWidth": false}}}%%
sequenceDiagram
    participant C as Client
    participant B as Booking Service
    participant R as Redis Filter
    participant D as Primary Database
    C->>B: POST reserve, seat IDs and Idempotency-Key
    B->>B: Validate admission, identity, quantity and request hash
    B->>R: Optional short ownership-token lease
    alt Filter rejects contention
        B-->>C: 409 conflict or bounded retry
    else Try authoritative reservation
        B->>D: Begin bounded transaction and claim idempotency key
        B->>D: Lock selected seats in sorted order
        D-->>B: Current authoritative seat states and prices
        B->>D: Insert reservation and seat list, update all seats
        B->>D: Save response and SeatHeld outbox event, commit
        alt Database commit verified
            B->>R: Release short filter lease by owner token
            B-->>C: 201 reservation ID and authoritative expires_at
        else Conflict or commit outcome unknown
            B-->>C: Conflict or retry same key to resolve outcome
        end
    end
```

</div>

*Diagram 4: `201 Created` comes after the database commit, never merely after Redis accepts a key.*

An example request is:

```http
POST /v1/events/{event_id}/reserve
Idempotency-Key: <UUIDv4>
```

```json
{
  "seat_ids": ["<seat-uuid-1>", "<seat-uuid-2>"]
}
```

Derive `user_id` from authentication, not the request body. Deduplicate seat IDs, enforce the one-to-four limit, and price from authoritative inventory.

### Database transaction

The following is a parameterized application transaction sketch. Placeholders such as `:seat_ids` are driver-bound values, not literal SQL.

```sql
BEGIN;
SET LOCAL lock_timeout = '100ms';
SET LOCAL statement_timeout = '500ms';

-- Claim the scoped idempotency record and handle a duplicate separately.
-- Lock requested seat rows in a stable order.
SELECT seat_id, status, price_cents, version
FROM seats
WHERE event_id = :event_id
  AND seat_id = ANY(:seat_ids)
ORDER BY seat_id
FOR UPDATE;

-- Application must verify every distinct requested seat exists
-- and is AVAILABLE. Otherwise ROLLBACK the entire transaction.
-- Capture one authoritative time after obtaining the locks.
SELECT clock_timestamp() AS hold_start;

-- Insert the reservation with expiry = hold_start + 10 minutes.
-- Insert every reservation_seats row with its server-side price snapshot.

UPDATE seats
SET status = 'HELD',
    reservation_id = :reservation_id,
    version = version + 1
WHERE event_id = :event_id
  AND seat_id = ANY(:seat_ids)
  AND status = 'AVAILABLE';

-- Verify updated row count equals the requested distinct seat count.
-- Save 201 response in idempotency_records and insert SeatHeld outbox.
COMMIT;
```

The new reservation and its seat rows are created inside this same transaction. Short locks end at commit; the **10-minute hold is durable data**, not a 10-minute database lock.

For later checkout/expiry/cancellation, lock the reservation first, then its seats in stable order. An initial hold only accepts `AVAILABLE` seats; it does not opportunistically steal an expired hold without the same release protocol.

Lock timeouts and bounded retries keep losers from exhausting the pool. Use `NOWAIT` or optimistic conditional updates where appropriate, but still enforce the complete multi-seat transaction. OCC's `version` helps detect stale updates; it does not remove write contention.

`SKIP LOCKED` is useful for work queues/expiry batches, not for silently reserving only two of four seats.

### Correct Redis lease pattern

Redis can cheaply reject a burst on the same seat:

```text
SET seat_filter:{event_id}:seat_id random_owner_token NX EX 2
```

The two-second filter lease is illustrative and **separate from the durable 600-second hold**. Holding this lease longer is not necessary for correctness.

A valid Lua equivalent is:

```lua
-- KEYS[1]: filter key; ARGV[1]: random ownership token
-- ARGV[2]: positive lease duration in seconds
local result = redis.call(
    'SET', KEYS[1], ARGV[1], 'NX', 'EX', tonumber(ARGV[2])
)
if result then
    return 1
end
return 0
```

`SET NX EX` is already atomic; Lua is useful for more elaborate checks. Release only your own lease:

```lua
if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
end
return 0
```

A 600-second Redis hold mirror may also be maintained as a projection, but **Redis and SQL cannot be made atomic merely by wrapping Redis commands in Lua**. If database commit fails or is unknown, resolve it through durable idempotency; do not report a successful hold from the cache.

Multi-key Lua in Redis Cluster requires keys in the same hash slot. Grouping every seat under an event hash tag can create a hot shard. Database atomicity remains the authority for multi-seat requests even if filters are per-seat.

## 6. Expiry: Logical Deadline Versus Physical Cleanup

The checkout deadline is the database's `hold_expires_at`, not the browser countdown or a Redis notification.

At the deadline, the reservation is **no longer eligible for confirmation** under this strict policy. Physical release and cache visibility may follow shortly afterward; "immediately available everywhere" is not a realistic distributed guarantee.

An expiry worker:

```text
Select due ACTIVE / PAYMENT_PENDING reservations in bounded batches
  -> Lock a reservation, using SKIP LOCKED for competing workers
  -> Lock its seats in sorted order
  -> Recheck deadline using current database time
  -> Release only HELD seats still owned by that reservation
  -> Mark reservation EXPIRED and write SeatReleased outbox
  -> Commit
```

Never release a seat based solely on `seat_id`, and never convert a `BOOKED` seat to `AVAILABLE` during hold expiry.

Redis keyspace expiry notifications are best-effort and may be delayed or lost. They can wake workers, but durable scans/reconciliation are mandatory. Measure expiry-worker lag and time until inventory becomes reservable again.

Successful booking and expiry contend on the same reservation/seat locks. Whichever is allowed by the validated state/deadline wins; the other must re-read state.

## 7. Flow C: Payment Completion and the Compensating Saga

Do not keep a database transaction open during a three-to-five-second PSP call. Authentication challenges and bank delays can last much longer.

<div class="architecture-diagram" role="region" aria-label="Payment saga records an attempt before external payment, confirms owned seats atomically, or records a durable refund when confirmation is impossible" tabindex="0" markdown="1">

```mermaid
%%{init: {"sequence": {"useMaxWidth": false}}}%%
sequenceDiagram
    participant C as Client
    participant B as Booking Service
    participant D as Database
    participant O as Saga and Outbox
    participant P as Payment Provider
    C->>B: POST checkout with scoped idempotency key
    B->>D: Lock reservation, verify owner and deadline
    B->>D: Record payment attempt and PaymentRequested event, commit
    B-->>C: 202 processing when outcome is not yet final
    D-->>O: Outbox dispatch
    O->>P: Idempotent payment operation outside DB transaction
    P-->>O: Verified success, failure, or ambiguous result
    O->>D: Persist provider outcome and attempt identity
    alt Success and all seats still owned before deadline
        O->>D: Confirm seats and reservation, booking rows, balanced ledger, outbox
        D-->>O: Booking committed
        O-->>C: Confirmed through status API or notification
    else Paid but reservation cannot be confirmed
        O->>D: Record REFUND_PENDING and RefundRequested, commit
        O->>P: Idempotent refund or authorization void
        P-->>O: Refund outcome
        O->>D: Persist reconciliation and compensating ledger
    else Payment outcome unknown
        O->>D: UNKNOWN state, schedule reconciliation
    end
```

</div>

*Diagram 5: External payment and inventory are not one atomic transaction. Durable progress and compensation make failures recoverable.*

### Checkout acceptance

Lock the reservation, authenticate its owner, verify the deadline and seat list, and ensure there is no conflicting active payment attempt.

Persist the attempt and its provider idempotency key **before** the external call. Change the reservation to `PAYMENT_PENDING` without silently extending its hold.

The saga can call the PSP immediately after commit or via the outbox worker. A client may receive `202 Accepted` and poll:

```http
GET /v1/reservations/{reservation_id}
```

`200` from a PSP HTTP endpoint does not necessarily mean funds were successfully captured. Verify the provider's actual object state, reservation metadata, amount, currency, and merchant/account context.

### Successful payment finalization

Persist the verified provider success so it survives retries. Then, in a bounded inventory transaction:

```text
Lock reservation -> lock all reserved seats
  -> Capture authoritative current time after lock acquisition
  -> Verify eligible reservation state and unexpired deadline
  -> Verify every seat is HELD by this reservation
  -> Update all seats to BOOKED
  -> Insert booking_seats uniqueness backstop
  -> Mark reservation CONFIRMED
  -> Post balanced ledger and BookingConfirmed outbox
  -> Commit
```

Use one captured cutoff for the whole finalization decision. `CURRENT_TIMESTAMP` in PostgreSQL is the transaction start time; for a deadline check after potentially waiting on locks, capture `clock_timestamp()` after acquiring them.

A conditional seat update is:

```sql
UPDATE seats
SET status = 'BOOKED',
    version = version + 1
WHERE event_id = :event_id
  AND seat_id = ANY(:reserved_seat_ids)
  AND status = 'HELD'
  AND reservation_id = :reservation_id;
```

This statement is safe **only inside the preceding locked, validated transaction**. Verify the updated count equals the reservation's full distinct seat count; otherwise roll back inventory confirmation.

The user owns the reservation, not an absent `user_id` column on the seat. A check that merely says `status='HELD'` can book somebody else's hold.

The deadline decision is made under lock before the update; physical commit can finish slightly later. State that contract rather than claiming the database can guarantee a wall-clock commit at exactly the displayed second.

### Charge, authorize/capture, and compensation

The supplied flow charges first, then confirms inventory. If confirmation cannot succeed, record a durable `REFUND_PENDING` task and refund the original payment idempotently.

An authorization/capture flow can reduce captured-payment refunds, but introduces its own hold/capture/release saga. It does not make the PSP and database atomic.

Payment failure can release an active hold according to policy. Unknown payment outcomes must not be treated as failure: reconcile them. Under this strict deadline, inventory may still expire while payment is unknown, and any later success must be compensated if ownership is gone.

Ticket issuance/email follows the committed `BookingConfirmed` outbox event. Failure to send an email does not undo the booking.

## 8. The Classic Race: Paid After the Hold Expired

Preserve the supplied timeline:

```text
10:00:00  User A holds Seat 14A; deadline is 10:10:00.
10:10:01  Expiry worker releases A's ownership.
10:10:02  User B holds Seat 14A.
10:10:03  A's payment-success webhook arrives.
```

The webhook's arrival time is not necessarily the provider's charge time. In this design, finalization nevertheless requires eligible ownership at the authoritative decision point.

The service verifies and stores A's payment result, then attempts the conditional, locked booking transaction. A no longer owns Seat 14A, so confirmation fails.

**Do not overwrite B's reservation. Do not discard the evidence that A was charged.**

Rollback the failed inventory confirmation, durably record compensation, and invoke an idempotent PSP refund such as Stripe's `POST /v1/refunds` for the original payment.

If refunds time out, keep `REFUND_PENDING`, query the provider, retry with the same operation key where supported, and escalate unresolved cases. "Automatic refund" is a workflow, not a guarantee that money returns immediately.

Refund postings use a new balanced journal; do not mutate old financial entries. Notify A of the outcome through an outbox event.

The same logic handles a webhook arriving twice or a process crashing after the charge but before finalization.

## 9. Redis Failure and Database Failover

### Redis crashes while 50,000 seats are held

Durable holds already exist in SQL **before any successful response**. Losing Redis therefore loses acceleration/projection state, not inventory ownership.

Redis AOF with `appendfsync everysec` and replicas can reduce downtime, but recent writes can still be lost. Redis Sentinel is a failover mechanism for a non-clustered deployment; Redis Cluster has its own topology/failover machinery. Neither turns asynchronous replication into a perfect inventory authority.

On Redis loss, either fall back to the database **at a reduced admission rate** or reject temporarily. Rebuild projections from durable holds and seat versions.

A read-only `SELECT` followed by an unconditional write is not a safe fallback. Every new hold/confirmation must still use the authoritative conditional/locked transaction.

### Database primary failover

The source's **10-30 seconds** is an illustrative outage window, not a guaranteed election duration. PostgreSQL failover and distributed SQL consensus are different mechanisms.

Stop new successful hold acknowledgments while the database is unavailable. **Do not keep accepting authoritative reservations in Redis until SQL returns.**

Fence the old writer and ensure the promoted primary retains every acknowledged inventory commit under the chosen durability policy. Async promotion that loses a previously confirmed booking can reopen a sold seat even if the SQL on each individual primary was correct.

If that guarantee cannot be established, pause reservations and reconcile. Retry uncertain operations by durable idempotency key with jitter and bounded budgets.

## 10. Reserved Seats Versus General Admission

Reserved seats are **non-fungible**: Seat 14A is a specific resource. General-admission tickets are **fungible**: a buyer wants a quantity, not a particular seat.

A single counter row for 20,000 tickets can become a serialization hotspot:

```sql
UPDATE inventory
SET remaining = remaining - :quantity
WHERE event_id = :event_id
  AND remaining >= :quantity;
```

This is a correct conditional update, but unbounded concurrent waiters can crush latency and pools.

### Inventory buckets

<div class="architecture-diagram" role="region" aria-label="General admission distributes a fixed inventory across one hundred authoritative buckets and uses conditional decrements with bounded retries" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    TOTAL["20,000 general-admission tickets"]
    B0["Bucket 0<br/>200 tickets"]
    B1["Bucket 1<br/>200 tickets"]
    BN["... Bucket 99<br/>200 tickets"]
    REQUEST["Admitted reservation request"]
    ROUTE["Stable/random bucket choice<br/>Bounded alternate-bucket attempts"]
    TX["Database transaction<br/>Conditional decrement and durable hold"]
    RESULT["Commit quantity allocation<br/>Or return sold out / retry later"]
    TOTAL --> B0
    TOTAL --> B1
    TOTAL --> BN
    REQUEST --> ROUTE
    ROUTE --> TX
    B0 --> TX
    B1 --> TX
    BN --> TX
    TX --> RESULT

    classDef inventory fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef request fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef transaction fill:#fef3c7,stroke:#d97706,color:#78350f
    class TOTAL,B0,B1,BN inventory
    class REQUEST,ROUTE,RESULT request
    class TX transaction
```

</div>

*Diagram 6: Sharding reduces a global counter hotspot without creating additional ticket rights.*

```sql
CREATE TABLE inventory_buckets (
    event_id UUID NOT NULL REFERENCES events(event_id),
    bucket_id INT NOT NULL,
    remaining INT NOT NULL CHECK (remaining >= 0),
    PRIMARY KEY (event_id, bucket_id)
);

UPDATE inventory_buckets
SET remaining = remaining - :quantity
WHERE event_id = :event_id
  AND bucket_id = :bucket_id
  AND remaining >= :quantity
RETURNING remaining;
```

Start with **100 buckets of 200 tickets**, totaling 20,000. Hashing `user_id` modulo 100 is an example first choice, not a guarantee of balanced load or a literal 100x throughput gain.

An empty bucket is not global sellout. Use bounded alternate-bucket selection. Multi-bucket requests require ordered locking/atomicity, and rebalancing must transfer existing rights rather than minting more inventory.

In the same transaction as decrement, persist the allocation's quantity and bucket provenance. Expiry/refund release it **exactly once** using a conditional state transition. The reserved-seat schema above needs a quantity-allocation table for this general-admission variant.

Raw Redis `DECR` is not an equivalent safe substitute: it can go negative and loses durable authority on failure. A check-and-decrement Lua script prevents local underflow, but would still need a rigorously durable bounded-rights design to replace the database.

## 11. Idempotency Is Not Exactly-Once Transport

Networks retry, browsers double-submit, brokers redeliver, and webhooks arrive out of order. Design for **effectively-once business transitions using durable identities**, not exactly-once message delivery.

Require a UUIDv4 `Idempotency-Key` for mutating client operations. Scope it to authenticated user and operation/event; store a canonical request hash.

| Existing key state | Response |
| --- | --- |
| Same key, different request | Reject reuse; it must not silently act on a different cart. |
| `PROCESSING` | Return a documented in-flight response, such as 409 with retry guidance or 202 with a status resource. |
| `COMPLETED` | Return the stored status/body for that operation after authenticating the caller. |
| Worker crashed mid-operation | Resume/reconcile from durable reservation and PSP attempt state, not merely from a wall-clock timeout. |

The booking service owns this record alongside the reservation transition. Inserting a key only in the API gateway does not atomically protect database inventory.

Serialize concurrent checkout requests for the same reservation, even if they use different client keys. Maintain one active provider attempt unless a prior attempt is conclusively resolved.

Use distinct stable provider keys for payment, refund, and other operations. Store the resulting provider IDs. Respect the provider's idempotency retention window; never assume it is infinite.

Webhook handlers verify the signature against the raw body, validate payment metadata/amount/currency, durably deduplicate provider event IDs, and acknowledge quickly after durable acceptance. Duplicate or out-of-order events must not regress a completed state.

Outbox relay and Kafka delivery can duplicate events. Ticket issuance should have a unique durable ticket/booking identity, and email retries should not create another booking.

## 12. Seat Maps, Events, and Financial Correctness

Cache static geometry separately from availability. A compact two-bit representation can encode the three seat states for a projection; a million clients should not poll every seat row directly.

Publish versioned changes through the transactional outbox. Apply newer versions only, tolerate duplicate delivery, and offer snapshot refresh when clients miss a range.

The cached map is a hint. A seat shown available can lose a reservation race; return a clear conflict rather than overwriting ownership.

Every database transition and its corresponding outbox row commit together. A relay using PostgreSQL CDC/Debezium or polling publishes to Kafka. This avoids a database-plus-broker dual write, but still requires retention, offsets, retry, and consumer deduplication.

Keep card data outside the booking database using the PSP's tokenized integration. Persist amounts, currency, operation IDs, and accounting facts; refunds and reconciliation are part of the financial lifecycle.

## 13. Failure Modes and Operational Probes

| Failure scenario | Immediate behavior | Recovery and probes |
| --- | --- | --- |
| Flash crowd or 5M-user stress burst | Waiting room grows; excess protected API traffic gets explicit 429/retry behavior. | Tune admission against transaction latency, lock waits, pool occupancy, and abandonment; 5,000 QPS is a starting assumption. |
| PSP timeout or network partition | Record `UNKNOWN`, not failed or booked. | Query by stored provider ID/key, process verified webhooks, and reconcile; an illustrative 60-second sweep is tunable. |
| Abandoned cart | Durable hold remains until deadline. | Expiry worker conditionally releases SQL ownership; monitor deadline-to-release lag. |
| Late paid webhook | Never overwrite a new holder. | Persist success, attempt validated finalization, then durable refund/void compensation if needed. |
| Redis restart/failover | Reduce admission or fall back safely to SQL. | Rebuild projections; track stale filter rejection and cache divergence. |
| Database failover | Pause authoritative hold success and unknown commits. | Fence writer, verify acknowledged-state retention, resolve by idempotency key. |
| Outbox/broker lag | Booking remains durable, notification is delayed. | Monitor oldest unpublished event, retry backlog, and consumer deduplication. |
| Refund timeout | Keep compensation pending. | Reconcile PSP result, retry with stable key where safe, and alert on aging unresolved payments. |

Important probes include hold success/conflict rates, hot-seat lock waits, transaction retries, active holds, expiry lag, payment age by state, paid-but-unconfirmed count, ledger imbalance, and sold-seat uniqueness violations.

Keep admission fair under bots, and avoid turning retries into a second flash crowd.

## 14. What to Test Before Calling the Design Safe

Run concurrency and fault-injection tests that establish the actual invariants:

```text
100 clients request the same seat -> one durable hold winner
Overlapping four-seat carts -> no partial successful carts
Same key retried after lost response -> same reservation result
Different checkout keys for one reservation -> no duplicate active payment
Expiry races payment finalization -> one authoritative inventory outcome
Late paid webhook after reallocation -> old payment compensated, new hold intact
Redis loses recent keys -> durable held/booked seats remain unavailable
Crash after PSP success -> payment reconciled, no blind second charge
Failover after acknowledged sale -> promoted authority retains sold state
Duplicate outbox/webhook -> no duplicate tickets or refunds
General-admission expiration retried -> quantity released exactly once
```

The practical summary is:

**Shape demand before the database. Hold inventory in short atomic transactions. Treat payments as a durable saga. Enforce ownership and deadlines at finalization. Compensate late success. Make retries harmless.**

That is how a reservation system survives the flash crowd without confusing a fast cache, a payment success, or a retry with permission to sell a seat twice.

## References

- [PostgreSQL row locking and deadlocks](https://www.postgresql.org/docs/current/explicit-locking.html)
- [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
- [Redis `SET NX EX`](https://redis.io/docs/latest/commands/set/)
- [Redis keyspace notifications and expiry behavior](https://redis.io/docs/latest/develop/pubsub/keyspace-notifications/)
- [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- [Stripe webhook delivery](https://docs.stripe.com/webhooks)

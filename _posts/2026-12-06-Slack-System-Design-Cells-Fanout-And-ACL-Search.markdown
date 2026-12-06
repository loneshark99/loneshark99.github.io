---
layout: post
title: "Slack System Design: Cells, Gateway Fan-Out, and ACL-Aware Search"
description: "A Principal-level Slack-style design at 50M DAU and 15M WebSockets, tracing tenant routing, sequencing, quorum ACKs, channel hubs, gateway delivery, CDC, and secure search with four diagrams."
date: 2026-12-06 14:00:00 -0800
categories: [system-design]
tags: [slack, system-design, multi-tenancy, websocket, pub-sub, search, distributed-systems]
---

# Slack System Design: Cells, Gateway Fan-Out, and ACL-Aware Search

Designing a Slack-like system is not just designing a chat API. It means isolating tenants, holding millions of connections, delivering ordered channel events, acknowledging durable writes, recovering missed messages, and searching private content without leaking it.

This Principal/L7+ walkthrough preserves the supplied architecture and message progression while distinguishing **design targets and simulation values from measured guarantees**. It describes an illustrative Slack-style platform, not Slack's verified production implementation.

## 1. Requirements, Scale, and the Simulation

| Dimension | Supplied target or example |
| --- | --- |
| Daily active users | **50M DAU**. |
| Concurrent connections | **15M WSS** connections; WSS means WebSocket over TLS. |
| Peak fan-out | **10M+ events/sec**, with the event-counting boundary defined explicitly. |
| Live-delivery objective | **Below 100 ms p99**, for a stated client/network population. |
| Enterprise isolation | Autonomous workspace cells; example **Cell-12** for an enterprise with **more than 10K seats**. |
| Cell gateway fleet | **50-100 nodes** in the example configuration. |
| Gateway capacity | Roughly **50,000 concurrent sockets/node**, with **50,000-100,000** explored as a capacity range. |
| Local gateway fan-out | Illustrative **2-4 ms** budget, not a universal benchmark. |
| Presence expiry | **45-second TTL**, refreshed by heartbeats. |
| Search freshness | Illustrative **1-2 seconds**, asynchronously after persistence. |

Define whether "10M events/sec" means unique channel events, hub-to-gateway deliveries, or final socket deliveries. They imply very different infrastructure sizes. For example, 10M final deliveries/sec at 500 payload bytes is about **5 GB/sec** before protocol overhead.

Likewise, 15M sockets at 50,000/node requires **300 gateways at theoretical full capacity**, before failure headroom and uneven placement. A 50-100-node cell has theoretical capacity for 2.5M-5M sockets at that density; enterprise seat count alone does not justify that fleet. Nodes may serve multiple devices per user, but fleet sizing still needs measured demand.

### Preserve the simulation, interpret it correctly

The supplied simulation ends with:

```text
Live simulation: Step 6/6
Gateway RAM writev() delivers to 50,000 sockets
Channel subscribers: 50,000 users
Internal network packets: 50 (-99.9%)
Elapsed latency: 39 ms
Delivery target: p99 < 100 ms
Broadcast complete
```

These numbers illustrate **one upstream delivery per interested gateway**, not 50 literal TCP packets for the entire broadcast.

If 50,000 subscribers are distributed across 50 gateways, the hub sends roughly **50 logical gateway deliveries** instead of 50,000 per-user deliveries:

```text
Reduction at the hub-to-gateway delivery boundary
  = 1 - 50 / 50,000
  = 99.9%
```

The gateways still perform 50,000 client-facing deliveries. Each internal event may occupy multiple network packets, and each client TCP/TLS stream has its own buffering, encryption, and retransmissions.

"Gateway delivers to 50,000 sockets" could instead describe one node, but then that particular node needs one upstream event, not 50. Do not mix the **broadcast's subscriber count** with the **per-node connection capacity**.

The supplied 39 ms is a simulated elapsed value, not a measured p99 distribution. The detailed five synchronous stage budgets below sum to approximately **40 ms**; the two figures are illustrative, not an exact accounting identity.

Finally, gateway delivery is the simulation's final live-delivery step. In the six-stage pipeline, **Step 6 is asynchronous CDC/search**, which is not part of the live-delivery latency budget.

## 2. Complete Architecture and Data Flow

<div class="architecture-diagram" role="region" aria-label="Slack-style architecture showing clients, global routing, enterprise cell gateways, Redis, ingestion, sequencer, message store, pub-sub hubs, CDC, and ACL search" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    CLIENT["Desktop / Web / Mobile<br/>WSS, Protobuf, cache, delta sync"]
    EDGE["Global Edge<br/>DNS / Anycast, Envoy, DDoS shield, token buckets"]
    DIRECTORY["Tenant-to-cell directory<br/>Workspace routing and migration epochs"]
    subgraph CELL["Autonomous workspace cell - Cell-12"]
        GW["Edge WebSocket Gateways<br/>50-100 nodes in the example<br/>Local channel-to-socket maps"]
        REDIS["Redis Cluster<br/>User/device-to-gateway sessions<br/>Presence heartbeats with 45s TTL"]
        INGEST["Stateless Message Ingestion<br/>AuthZ, DLP, idempotency"]
        SEQ["Channel Sequencer<br/>Fenced owner and ordered acceptance"]
        DB["ScyllaDB message history<br/>Workspace/channel/month partitions"]
        BUS["Kafka or NATS JetStream<br/>Durable event backplane"]
        HUB["Channel Hub Tier<br/>One subscription per channel per gateway"]
        CDC["ScyllaDB-aware CDC connector<br/>Kafka / enrichment / replay"]
        SEARCH["OpenSearch<br/>ACL-filtered search and eDiscovery"]
        AUTH["Authoritative membership and policy<br/>User's permitted channels"]
        GW <-->|"Session registration and presence"| REDIS
        GW -->|"Internal gRPC SendMessage"| INGEST
        INGEST --> SEQ
        INGEST -->|"Quorum write"| DB
        INGEST -->|"Committed event fast path"| BUS
        BUS --> HUB
        HUB -->|"One frame per interested gateway"| GW
        DB -->|"CDC log-table records"| CDC
        CDC -->|"Idempotent live-event repair"| BUS
        CDC -->|"Versioned index updates"| SEARCH
        INGEST -->|"Authorize write"| AUTH
        SEARCH -->|"Current query authorization"| AUTH
    end
    CLIENT <-->|"Long-lived connection"| EDGE
    EDGE --> DIRECTORY
    EDGE <-->|"Route authenticated workspace traffic"| GW
    CLIENT -->|"Search and history APIs through edge"| EDGE

    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef service fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef data fill:#fef3c7,stroke:#d97706,color:#78350f
    class CLIENT,EDGE,GW,HUB edge
    class DIRECTORY,INGEST,SEQ,CDC,AUTH service
    class REDIS,DB,BUS,SEARCH data
    style CELL fill:#f8fafc,stroke:#cbd5e1
```

</div>

*Diagram 1: The write/ACK path, live pub/sub fan-out, and asynchronous indexing path are distinct. CDC repair closes the fast-path publication gap.*

## 3. Client Tier: WSS, Protobuf, Cache, and Delta Sync

Desktop, web, and mobile clients establish long-lived WSS connections. Protobuf is an example compact event format; protocol negotiation and schema evolution remain necessary.

A local cache makes channel history and optimistic UI responsive. **SQLite** is suitable for some desktop/mobile clients; web clients typically need a browser-appropriate store such as IndexedDB, rather than assuming native SQLite is universally available.

A send request includes:

```text
client_nonce
channel_id
message body and protocol version
```

`client_nonce` correlates an optimistic message with the server ACK and provides an idempotency key when scoped to the authenticated workspace/user. A nonce alone is not authorization.

After interruption, clients reconnect with backoff and jitter, authenticate again, and delta-sync from a durable channel cursor. Deduplicate overlap with live delivery using stable message identity.

**Viewport-only presence subscriptions** reduce ephemeral traffic: clients request detailed presence for people they currently display instead of continuously tracking every workspace member. This is a product/traffic policy, not the authorization rule for message delivery.

## 4. Global Routing: DNS, Anycast, Envoy, and Tenant Cells

DNS directs `{tenant}.slack.com` to the global edge; Anycast can steer traffic to nearby edge locations. These are complementary mechanisms, not one interchangeable operation.

The edge provides a DDoS shield, TLS handling, token buckets, connection admission, and routing through a tenant-to-cell directory.

Validate the authenticated workspace against the requested hostname. Do not route or authorize solely from a user-controlled host name.

Once a WebSocket is established, its TCP connection stays attached to that serving path; DNS changes do not migrate an existing socket. Tenant moves and gateway failures need explicit reconnect/routing behavior.

If Envoy terminates TLS, gateways receive either a protected plaintext hop or a separately encrypted internal connection. If gateways terminate TLS themselves, their send path must use the TLS library or supported kTLS integration. Raw `writev()` does not encrypt an ordinary TLS socket.

## 5. Cell-Based Multi-Tenancy and Failure Isolation

An **autonomous enterprise cell** groups gateway, ingestion, storage, bus, hub, presence, and search resources around a tenant or bounded tenant set.

The supplied example dedicates **Cell-12 to an enterprise above 10K seats**. Smaller workspaces might share cells with quotas and tenant-aware scheduling.

The goal described as **"zero blast radius"** is better stated as **bounded blast radius**. A cell limits shared worker, queue, and storage failures, but global DNS, edge routing, control-plane changes, identity dependencies, and shared infrastructure can still affect multiple cells.

Principal-level decisions include:

- Which resources are genuinely cell-local and which remain shared.
- Tenant admission, CPU/storage/network quotas, and hot-channel isolation.
- Independent rollout, monitoring, capacity headroom, and restore procedures.
- Fenced routing epochs and migration plans that avoid two authoritative cell owners.

Do not silently route a failed cell to another cell that lacks its data or sequencing authority. Failover requires replicated state and an explicit consistency/recovery policy.

## 6. Gateways and Redis: Connection State Is Not Durable History

Gateways hold sockets and a local map:

```text
channel_id -> Set<connection>
connection -> authenticated session, device, send queue, progress cursor
```

Redis stores a **gateway session and presence directory**. The conceptual `user_id -> gw_node` mapping must usually support multiple devices and sessions:

```text
(workspace_id, user_id, device/session_id)
  -> gateway_id, connection_generation, expiry
```

A 45-second presence TTL is refreshed by heartbeats sent more frequently than the expiry. Delayed heartbeats or a Redis outage can make presence stale; treat presence as approximate.

On reconnect, update the mapping safely so an old gateway's cleanup cannot delete a newer session. Use ownership/generation checks.

Redis does not own the actual sockets and is not the message system of record. Gateways should not need a Redis round trip for every local delivery; their local maps serve the hot path.

### Gateway bottleneck and recovery

The supplied gateway responsibility is local fan-out with an approximately **2-4 ms** budget and roughly **50,000 sockets/node**.

It reduces **internal per-user routing amplification**, not final client-facing bandwidth. It shares immutable payloads and queues references; `writev()` gathers header/body buffers for **one socket per call**, rather than duplicating a frame with one magic broadcast syscall.

Slow sockets get bounded queues, independent send cursors, and partial-write handling. Queue overflow leads to a controlled disconnect and history recovery, without blocking fast clients.

An illustrative trigger is **sustained CPU above 80%**, but load shedding should also consider event-loop delay, queue age, memory, and downstream saturation:

| Tier | Example policy |
| --- | --- |
| Tier 1 | Coalesce/drop low-value ephemeral events, such as typing updates; reduce optional presence work. |
| Tier 2 | Restrict new connections and expensive requests, enforce tenant/channel quotas, and reject new writes explicitly before acceptance when needed. |
| Tier 3 | Evict slow sessions or drain overloaded gateways with bounded reconnect instructions and jitter. |

Never silently discard an acknowledged durable message. On node loss, clients reconnect to sibling gateways with headroom and delta-sync. A reconnect storm is itself a capacity event.

The implementation details are covered in [Edge WebSocket Gateways and `writev()`]({% post_url 2026-12-06-Edge-WebSocket-Gateways-And-Writev %}).

## 7. Channel Hubs: One Subscription per Gateway

This is the key fan-out optimization.

<div class="architecture-diagram" role="region" aria-label="Channel hub delivers once to each interested gateway, which expands the event into local subscriber sends" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    EVENT["One committed channel event"]
    HUB["Channel Hub<br/>channel_id to interested gateways"]
    G1["Gateway A<br/>One upstream subscription<br/>1,000 local subscribers"]
    G2["Gateway B<br/>One upstream subscription<br/>1,000 local subscribers"]
    GN["... Gateway 50<br/>One upstream subscription<br/>1,000 local subscribers"]
    U1["Local socket sends<br/>Shared payload, separate TCP streams"]
    U2["Local socket sends"]
    UN["Local socket sends"]
    EVENT --> HUB
    HUB -->|"One logical event"| G1
    HUB -->|"One logical event"| G2
    HUB -->|"One logical event"| GN
    G1 --> U1
    G2 --> U2
    GN --> UN

    classDef hub fill:#0f172a,stroke:#0f172a,color:#ffffff
    classDef gateway fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef client fill:#dcfce7,stroke:#16a34a,color:#14532d
    class EVENT,HUB hub
    class G1,G2,GN gateway
    class U1,U2,UN client
```

</div>

*Diagram 2: Fifty logical internal deliveries expand into 50,000 local client deliveries in this balanced example.*

For a channel with **N subscribers across G gateways**:

```text
Hub-to-gateway work: O(G)
Final client delivery work: O(N)
```

The optimization does not eliminate O(N) delivery. It moves local expansion to the machines that already own the connections.

Register one hub subscription when the first eligible local session subscribes, and remove it when the last leaves. Handle membership revocation, reconnect races, and hub/gateway restarts.

Shard hub ownership by workspace/channel with fencing. In Kafka, a consumer group normally assigns a partition to one consumer, so a hub tier must explicitly distribute events to every interested gateway; putting all gateways in one consumer group does not broadcast each event to all of them.

For hot channels, the single channel-owner path may become a bottleneck. Batch transport, hierarchical fan-out, and gateway-local expansion help while preserving a defined ordering authority.

## 8. Ingestion, Sequencing, and Durable Sender ACK

The **stateless ingestion fleet** uses internal gRPC and performs authentication context validation, channel authorization, DLP checks, idempotency, ordering coordination, and persistence.

Synchronous DLP policy checks must fit the acceptance budget or reject/defer the request explicitly. Moving a mandatory check after ACK changes the compliance contract.

### Sequencer: monotonic IDs need an owner

The supplied design uses **HLC/Snowflake-style 64-bit message IDs scoped to a channel**.

Those formats can help with uniqueness and time-like sorting, but **neither HLC nor independently generated Snowflake IDs alone guarantees strictly monotonic channel acceptance order**.

For strict ordering, use a fenced channel owner/leader that serializes acceptance, or a log/consensus-backed order. Define leader failover, clock rollback, ID bit allocation, and sequence overflow behavior.

Concurrent writes can obtain IDs in one order and finish database writes in another. Serialize ordered publication or buffer/reconcile it using an authoritative accepted-event order; do not assume sorting IDs repairs every failure case.

IDs can have gaps after failed attempts. A gap is not necessarily a missing committed message, so recovery needs authoritative cursor/commit semantics.

### Quorum write and ACK meaning

The example performs a synchronous **ScyllaDB `LOCAL_QUORUM` write**. With replication factor three in the local datacenter, that generally requires acknowledgments from two local replicas.

This improves resilience to replica failures, but it is **not** cross-region durability, universal fsync semantics, or a guarantee against loss of the entire local datacenter. Verify replication, commit-log configuration, and recovery requirements.

After accepted persistence, reply:

```text
ACK {message_id, client_nonce}
```

The ACK means **the message was accepted under the stated persistence policy**. It does not mean every recipient received it, every client rendered it, or search indexed it.

If the connection drops after persistence but before ACK, the client retries with the same scoped nonce. Return the original result instead of creating a second logical message. Concurrent retries need an atomic/idempotent acceptance mechanism, not an in-memory cache alone.

## 9. Backplane: Kafka or NATS JetStream

The supplied design names **Kafka / NATS** as alternatives. Use NATS **JetStream** when durable replay is required; Core NATS by itself is an at-most-once live transport.

For Kafka, key events by **workspace and channel identity**, so a channel's ordered publication reaches one partition. Partition order is append order; it does not correct competing producers that publish accepted messages out of order.

Preserve per-channel ordering through producer retries, partition changes, hub failover, and consumer processing. With JetStream, define subjects, stream/consumer layout, acknowledgment policy, and ordering handling rather than assuming it behaves exactly like a Kafka partition.

Redelivery is normal. Gateways/hubs must deduplicate by event identity, and clients must tolerate replay during reconnect.

### The direct-publish dual-write gap

The supplied live path is:

```text
Persist message -> sender ACK -> ingestion publishes to Kafka / JetStream
```

A process can crash after the database write/ACK and before publication. Therefore, this is **not automatically "zero dual-writes."**

Preserve the low-latency publish as a fast path, but make the durable message change recoverable through a **CDC-driven repair relay** or another storage-supported atomic publication design. The repair path republishes accepted messages idempotently.

That preserves eventual live/history recovery, but a repair-delivered message may miss the normal 100 ms target. Measure and state this failure-mode exception.

If strict channel delivery order is mandatory, coordinate fast and repair paths through the authoritative ordered relay. A generic CDC connector across database streams does not itself guarantee channel-wide ordering.

Alternatively, make a durable ordered log the acceptance authority and project it to storage. That is a different write/ACK architecture, not a free substitution into the existing database-first pipeline.

## 10. Primary Message Store: ScyllaDB and Bucketed History

ScyllaDB is an LSM-based system-of-record choice. The supplied partition key is:

```text
Partition key: (workspace_id, channel_id, month_bucket)
Clustering key: message_id
```

A conceptual schema is:

```sql
CREATE TABLE messages_by_channel (
    workspace_id text,
    channel_id text,
    month_bucket text,
    message_id bigint,
    author_id text,
    body blob,
    PRIMARY KEY ((workspace_id, channel_id, month_bucket), message_id)
) WITH CLUSTERING ORDER BY (message_id DESC);
```

This supports bounded recent-history reads by channel/month and message cursor. It is **not literally O(1) history retrieval**: returning k messages costs at least O(k), and storage lookups depend on partition size, cache, SSTables, compaction, and tombstones.

Monthly buckets bound ordinary partitions, but very hot channels may need smaller time buckets or carefully designed shards. Sharding adds merge work when reading ordered history.

Page across bucket boundaries. Define edit/delete events, retention, legal holds, attachment references, and repair separately. A read-after-ACK contract also requires suitable read consistency and replica locality.

## 11. Async CDC: Search Projection and Live-Event Repair

The supplied component is **Debezium CDC into Kafka**, followed by ACL enrichment and OpenSearch indexing, with a **1-2 second** freshness target.

For ScyllaDB, be precise about the integration: native CDC exposes changes through **CDC log tables**. A ScyllaDB-aware source connector can consume those changes and use Debezium/Kafka Connect infrastructure. Do not assume a stock generic Debezium connector directly tails ScyllaDB's physical commit-log files.

Verify connector support for the deployed versions, snapshots, deletes, TTL, schema evolution, offsets, CDC retention, and operational failure modes.

The pipeline is:

```text
ScyllaDB CDC log records
  -> ScyllaDB-aware connector
  -> Kafka change stream
  -> Version-aware materialization and ACL enrichment
  -> OpenSearch upsert/delete
```

CDC removes the need for ingestion to synchronously write the search index. It does not, by itself, fix an unrelated direct database-plus-live-bus publish unless that CDC stream also powers repair.

Use deterministic document IDs and event versions so retries are safe and late updates do not overwrite newer content. Materialize partial changes where needed.

Monitor lag, replay offsets, failed records, retention headroom, and reconciliation. A 1-2 second target is not a hard upper bound during outages or backlogs.

## 12. ACL-Aware Search and eDiscovery

OpenSearch documents carry at least:

```text
workspace_id
channel_id
message_id
message content/version
ACL or visibility metadata as needed
```

The supplied rule is:

```text
workspace_id = authenticated workspace
AND channel_id IN current user's permitted channels
```

<div class="architecture-diagram" role="region" aria-label="Search request obtains current server-side channel permissions and enforces workspace and channel filters before returning results" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    USER["Authenticated user<br/>Search text"]
    SERVICE["Search API<br/>Tenant context from authentication"]
    AUTH["Current membership / policy<br/>Allowed channels and ACL version"]
    QUERY["Server-built query<br/>Workspace AND allowed channel filter"]
    INDEX["OpenSearch<br/>Indexed message projection"]
    RESULTS["Authorized results<br/>Filtered hits, counts, snippets"]
    USER --> SERVICE
    SERVICE --> AUTH --> QUERY --> INDEX --> RESULTS
    RESULTS --> USER

    classDef service fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef auth fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef data fill:#dcfce7,stroke:#16a34a,color:#14532d
    class USER,SERVICE,QUERY service
    class AUTH auth
    class INDEX,RESULTS data
```

</div>

*Diagram 3: Indexed ACL metadata helps selection, but current authorization must be enforced by trusted server-side policy.*

An illustrative query is:

```json
{
  "query": {
    "bool": {
      "must": [
        { "match": { "body": "deployment incident" } }
      ],
      "filter": [
        { "term": { "workspace_id": "workspace-example" } },
        { "terms": { "channel_id": ["channel-a", "channel-b"] } }
      ]
    }
  }
}
```

Map identity fields as exact-match `keyword` fields. Build the allowed-channel list on the server; never trust a client-supplied list or allow unrestricted direct index access.

Membership changes can be newer than the search projection. Use current authorization, prompt cache invalidation/versioning, and fail-closed behavior for revocation. Filter before exposing snippets, counts, aggregations, or autocomplete suggestions; post-filtering visible hits alone can leak metadata.

For users with very large membership sets, evaluate query-size limits, permission-aware index layouts, policy groups, or OpenSearch document-level security rather than assuming an arbitrarily large `IN` list is cheap.

eDiscovery has a **separate, audited compliance authorization model**. A legal reviewer may be permitted to search held content outside ordinary channel membership. Do not grant that capability implicitly to normal users.

Retention, legal hold, deletion, edits, exports, and index reconciliation must follow the compliance policy; CDC alone is not an eDiscovery product.

## 13. Six-Stage End-to-End Message Progression

<div class="architecture-diagram" role="region" aria-label="Sequence of ingress, channel ordering, quorum persistence and ACK, backplane publication, local delivery, and asynchronous search indexing" tabindex="0" markdown="1">

```mermaid
%%{init: {"sequence": {"useMaxWidth": false}}}%%
sequenceDiagram
    participant C as Client
    participant G as Edge and Gateway
    participant I as Ingestion
    participant Q as Channel Sequencer
    participant D as ScyllaDB
    participant B as Event Bus
    participant H as Channel Hub
    participant R as Receiving Gateways
    participant S as CDC and Search
    C->>G: 1. WSS send: nonce, channel, payload (~5 ms ingress)
    G->>I: Authenticated internal gRPC request
    I->>Q: 2. Order accepted channel request (~3 ms)
    Q-->>I: Message identity and ordering authority
    I->>D: 3. LOCAL_QUORUM persistence (~12 ms)
    D-->>I: Accepted under persistence policy
    I-->>G: ACK: message_id, client_nonce
    G-->>C: Sender sees durable acceptance
    I->>B: 4. Committed-event fast path (~5 ms)
    B->>H: Channel-keyed ordered dispatch
    H->>R: 5. One event per interested gateway (~15 ms total)
    Note over R: Local fan-out budget ~2-4 ms within stage 5
    R-->>C: Recipient socket deliveries with independent progress
    D-->>S: 6. Async ScyllaDB CDC projection (~1-2 s target)
    S->>S: ACL enrichment and versioned OpenSearch update
    S-->>B: Idempotent publication repair when necessary
```

</div>

*Diagram 4: The client lane represents sender and recipient roles. Sender ACK precedes recipient completion and asynchronous search visibility.*

| Step | Supplied budget | Responsibility and caveat |
| --- | --- | --- |
| **01: Ingress** | **~5 ms** | Edge validates session/tenant and forwards the Protobuf frame to the cell gateway/ingestion path. |
| **02: Ordering** | **~3 ms** | Channel sequencing assigns identity and authoritative acceptance order; HLC/Snowflake encoding alone is insufficient. |
| **03: Durability and ACK** | **~12 ms** | Local quorum persistence, then sender ACK with message ID and nonce. Includes the declared acceptance policy, not recipient delivery. |
| **04: Backplane** | **~5 ms** | Committed payload dispatch through Kafka or JetStream; repair closes the crash gap. |
| **05: Hub and gateway fan-out** | **~15 ms** | Hub sends once per active gateway; local fan-out aims for **~2-4 ms within this stage**. |
| **06: Async CDC/search** | **~1-2 s** | Change capture, enrichment, index updates, and reconciliation; outside the live-delivery budget. |

The synchronous stage budgets sum to approximately **40 ms**, leaving nominal room under the 100 ms target. Summing per-stage p99s does **not** establish an end-to-end p99: tail correlations, network distance, queueing, GC, retries, and client connectivity matter.

Define the SLA start/end points: send to acceptance ACK, send to gateway delivery, or send to recipient render are different measurements. Offline and deliberately evicted slow consumers recover through history, not the normal connected-client latency objective.

## 14. Principal-Level Failure and Trade-Off Checklist

| Failure or pressure | Required behavior |
| --- | --- |
| Gateway dies | Fenced session cleanup, sibling reconnect, bounded admission, cursor-based delta sync. |
| Redis presence expires | Presence may become stale; durable message access remains governed by authorization and history. |
| Sequencer owner changes | Fence the old owner and preserve defined channel ordering/idempotency. |
| Database write times out | Outcome may be unknown; retry by stable request identity rather than blindly creating another message. |
| Ingestion dies after ACK | CDC/ordered relay repair recovers publication; record the latency exception. |
| Bus or hub redelivers | Deduplicate safely and preserve channel-order semantics. |
| One channel becomes hot | Isolate quotas, hub work, storage partitions, and per-gateway queues without bypassing ordering. |
| Search CDC lags | Show freshness honestly, replay/reconcile, and retain enough CDC history for recovery. |
| Membership is revoked | Enforce current policy immediately, including cached searches, snippets, and live subscriptions. |
| Cell fails | Restore/fail over with data and ownership guarantees; "autonomous" does not mean automatic cross-cell recovery. |

The central design lesson is:

**Cells bound shared failure. Channel hubs reduce internal fan-out to gateways. Gateways isolate sockets. Durable history makes live delivery recoverable. Current ACL enforcement makes asynchronous search safe.**

Those responsibilities work together; none is replaced by `writev()`, a quorum setting, a timestamp-like ID, or a CDC connector.

## References

- [ScyllaDB consistency levels](https://docs.scylladb.com/manual/stable/cql/consistency.html)
- [ScyllaDB change data capture](https://docs.scylladb.com/manual/stable/features/cdc/index.html)
- [ScyllaDB CDC Kafka source connector](https://github.com/scylladb/scylla-cdc-source-connector)
- [Apache Kafka design](https://kafka.apache.org/41/design/design/)
- [NATS JetStream](https://docs.nats.io/concepts/jetstream)
- [OpenSearch document-level security](https://docs.opensearch.org/latest/security/access-control/document-level-security/)
- [Linux `writev()`](https://man7.org/linux/man-pages/man2/readv.2.html)

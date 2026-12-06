---
layout: post
title: "Deep Dive: Edge WebSocket Gateways and Vectorized writev() I/O"
description: "Inside a high-connection-count messaging gateway: reactor loops, channel fan-out, shared buffers, writev and io_uring, TLS boundaries, and bounded slow-consumer recovery, explained with five diagrams."
date: 2026-12-06 13:55:00 -0800
categories: [system-design]
tags: [websocket, networking, linux, distributed-systems, performance, system-design]
---

# Deep Dive: Edge WebSocket Gateways and Vectorized `writev()` I/O

In a real-time enterprise messaging platform, the **Edge WebSocket Gateway** bridges persistent client connections and backend services. Its challenge is not just accepting connections: it must deliver one channel event to hundreds of local subscribers without unnecessary allocation, copying, or blocking.

This is a useful Principal/L7+ systems-design discussion because it connects application fan-out, operating-system I/O, framing, encryption, and recovery.

The architecture below is an **illustrative Slack-like design**, not a claim about Slack's private implementation. Gateway capacity, workspace cells, service names, ScyllaDB, and numeric limits are example design choices rather than universal requirements.

**The key distinction:** `writev()` gathers multiple buffers into **one socket write**. It does not broadcast to multiple sockets with one call, guarantee one TCP packet, or automatically provide end-to-end zero-copy.

On narrow screens, scroll the diagrams horizontally to keep their labels readable.

## 1. Anatomy of an Edge WebSocket Gateway

An HTTP API server is often stateless at the application layer, although HTTP keep-alive and HTTP/2 mean it does **not** necessarily close the connection after every request. A WebSocket gateway is explicitly **stateful with respect to long-lived network sessions**.

For a capacity-planning example, consider **50,000 to 100,000 concurrent TCP/WebSocket connections per gateway** inside an enterprise workspace cell. Whether a machine can sustain that depends on message rate, TLS, memory, file-descriptor limits, network capacity, and queue policy.

### Internal architecture of one gateway node

<div class="architecture-diagram" role="region" aria-label="Gateway internals connecting client sockets, session maps, message ingestion, channel hubs, and outbound queues" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    CLIENTS["Clients<br/>50,000+ persistent connections"]
    subgraph GW["Edge WebSocket Gateway - gw-04"]
        LOOP["1. Non-blocking I/O loop<br/>epoll / kqueue, or io_uring completion handling"]
        MAP["2. Connection and channel maps<br/>fd_to_session: fd to UserSession<br/>channel_subs: channel to local sessions"]
        QUEUE["3. Broadcast buffers and send queues<br/>Shared immutable payload<br/>Bounded per-socket ring buffers"]
        LOOP -->|"Parse incoming frames"| MAP
        MAP -->|"Local subscriber lookup"| QUEUE
        QUEUE -->|"Flush ready sockets"| LOOP
    end
    INGEST["Message Ingestion Service"]
    HUB["Channel Hub Tier"]
    CLIENTS -->|"Incoming client frames"| LOOP
    LOOP -->|"Outbound server frames"| CLIENTS
    MAP -->|"gRPC SendMessage"| INGEST
    MAP -.->|"One upstream subscription per local channel"| HUB
    HUB -->|"One broadcast event per subscribed gateway"| QUEUE

    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef backend fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef client fill:#fef3c7,stroke:#d97706,color:#78350f
    class LOOP,MAP,QUEUE edge
    class INGEST,HUB backend
    class CLIENTS client
    style GW fill:#f8fafc,stroke:#cbd5e1
```

</div>

*Diagram 1: The gateway holds connection state. Ingestion handles writes; channel hubs route events back to interested gateways.*

### Why not one OS thread per connection?

Spawning 50,000 OS threads creates substantial stack-memory and scheduling pressure. Instead, gateways use **event-driven, non-blocking I/O**, often implemented in Go, Rust, C++, or Java/Netty.

Linux `epoll` and BSD/macOS `kqueue` notify an application when sockets are ready for I/O. A reactor dispatches a bounded amount of work and returns to other connections. Multiple event loops can shard connections across cores.

`io_uring` is a related but different model: it submits operations and reports completions, rather than being merely another readiness reactor. A Go goroutine per connection can also be reasonable: goroutines are not one-to-one OS threads, and Go's networking runtime multiplexes socket readiness.

Keep expensive business logic and blocking backend calls off the socket event loop. An asynchronous gRPC call still needs deadlines and bounded in-flight work.

### The three core in-memory structures

| Structure | Responsibility |
| --- | --- |
| **Socket-to-session table:** `fd -> UserSession` | Authenticated `user_id`, `workspace_id`, device metadata, protocol state, and a bounded outbound queue. |
| **Local subscription index:** `channel_id -> Set<fd>` | Finds local recipients without asking a backend for every delivery. |
| **Kernel socket state and buffers** | Per-connection TCP state, send/receive buffering, and packet bookkeeping such as Linux `sk_buff` structures. |

When 300 local users on `gw-04` subscribe to `#general`, the gateway can register **one upstream subscription** for that channel. The hub then sends one event to the gateway, which expands it into 300 local deliveries.

Maintain that upstream subscription while at least one eligible local session needs it; remove it when the local count reaches zero. Handle reconnect races, authorization changes, and stale sessions. In practice, use a connection identity or generation alongside an `fd`: descriptor numbers can be reused after close.

### Connection memory: estimate, then measure

Using an illustrative **20 KB of combined kernel and user-space overhead per connection**:

```text
50,000 connections x 20 KB ~= 1 GB
100,000 connections x 20 KB ~= 2 GB
```

This is a decimal, back-of-the-envelope estimate, **not a Linux per-socket guarantee**. Kernel buffer accounting/autotuning, active traffic, TLS state, subscription entries, allocator overhead, and pending sends can change it substantially.

Socket buffers do not necessarily allocate their full configured maximum eagerly. A `sk_buff` is packet/buffer metadata, not the entire fixed cost of one socket.

Budget baseline connection memory **plus** active queues, shared-message retention, TLS, and process overhead. Check file-descriptor limits, connection churn, and load-balancer timeouts as well.

## 2. End-to-End Design and Message Data Flow

The local I/O optimization makes sense only in the context of the complete delivery path.

<div class="architecture-diagram" role="region" aria-label="Message flow from sender through ingestion and durable storage to hub fan-out, receiving gateways, and reconnect history" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    SENDER["Sender"]
    EDGE["Sender gateway<br/>Authenticate session"]
    INGEST["Ingestion<br/>Authorize channel, validate,<br/>assign message identity"]
    STORE["Durable message history<br/>ScyllaDB is one possible choice"]
    EVENT["Reliable event publication<br/>For example, an outbox or durable log"]
    HUB["Channel Hub<br/>Route to subscribed gateways"]
    GWA["gw-04<br/>300 local subscribers"]
    GWB["Other subscribed gateways"]
    USERS["Local recipients<br/>Per-socket delivery"]
    SYNC["Reconnect and delta-sync API<br/>Resume from durable cursor"]
    SENDER --> EDGE --> INGEST
    INGEST -->|"Persist accepted message"| STORE
    INGEST -->|"Coordinate commit and publication"| EVENT
    EVENT --> HUB
    HUB -->|"One event"| GWA
    HUB -->|"One event per gateway"| GWB
    GWA -->|"Local fan-out"| USERS
    USERS -.->|"Reconnect after interruption"| SYNC
    SYNC -->|"Authorized history query"| STORE
    STORE -->|"Missing messages"| SYNC

    classDef edge fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef backend fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef data fill:#fef3c7,stroke:#d97706,color:#78350f
    class EDGE,GWA,GWB edge
    class INGEST,EVENT,HUB,SYNC backend
    class SENDER,STORE,USERS data
```

</div>

*Diagram 2: Durable acceptance, event routing, local broadcast, and history recovery are separate responsibilities.*

The gateway decodes a client's masked frame, associates it with an authenticated session, and forwards a `SendMessage` request. Ingestion validates authorization and content, then coordinates durable storage and event publication.

Avoid an unprotected database-plus-publish dual write: a crash between them can leave an accepted message with no live notification. An outbox or durable log is one way to make publication recoverable.

The hub tracks **gateway-level subscriptions**, not necessarily every individual socket. Each receiving gateway does its own local recipient lookup and queues delivery.

Live delivery is not the durable source of truth. Ordering, message IDs, deduplication, authorization, and cursor-based history let a client recover after a gateway restart or slow-consumer disconnect.

## 3. Why Naive `write()` Fan-Out Creates Avoidable Work

Suppose a broadcast arrives for `#announcements`, and `gw-04` has **300 local subscribers**.

Here is the original naive pattern, retained to show the cost:

```c
/* Anti-pattern illustration, not a production-safe send loop. */
for (int i = 0; i < 300; i++) {
    char *packet = malloc(header_len + payload_len);
    memcpy(packet, ws_header, header_len);
    memcpy(packet + header_len, payload, payload_len);
    write(subscriber_fds[i], packet, header_len + payload_len);
    free(packet);
}
```

It allocates a combined packet and copies the same payload for every subscriber.

The sketch also omits allocation failure, partial writes, `EINTR`, `EAGAIN`, connection errors, and `SIGPIPE` handling. On a non-blocking socket, freeing the packet after a short write without preserving the unsent suffix loses data.

### Cost 1: allocation and copying

For **N recipients** and **P payload bytes**, this pattern introduces approximately **O(N x P)** avoidable user-space payload copying and O(N) packet allocations per message.

That creates allocator pressure in C/C++, and potentially garbage-collection pressure in managed runtimes. `write()` itself does not require these allocations: a single shared, pre-framed contiguous buffer can also be reused across sockets.

### Cost 2: syscall entry and exit

For 20 messages per second delivered to 300 recipients:

```text
20 messages/sec x 300 recipients = 6,000 socket writes/sec
```

A syscall crosses the user/kernel privilege boundary. That is **not necessarily an OS thread context switch**. Entry/exit costs and mitigations such as KPTI vary by hardware and kernel; KPTI primarily addresses Meltdown-class exposure, not every Spectre mitigation.

Six thousand calls per second is not automatically a bottleneck. Measure it alongside allocation, TLS, networking, and application work.

Most importantly: **one `writev()` per recipient still makes 6,000 calls/sec** in this example. It removes concatenation, not the number of destination sockets.

## 4. What `writev()` Actually Does

`writev()` is a POSIX **gather-write** operation. It accepts scattered user-space buffers and writes their contents in order to **one file descriptor**.

```c
#include <sys/uio.h>

struct iovec {
    void  *iov_base;  /* Starting address of a buffer. */
    size_t iov_len;   /* Bytes available from that address. */
};

ssize_t writev(int fd, const struct iovec *iov, int iovcnt);
```

The `iovec` definition above shows the system-provided structure; do not redefine it after including `<sys/uio.h>`.

For a server frame, the two buffers might be:

```c
/* Sketch: ownership and retry handling are described below. */
struct iovec parts[2] = {
    { .iov_base = ws_header, .iov_len = header_len },
    { .iov_base = payload,   .iov_len = payload_len }
};

ssize_t written = writev(fd, parts, 2);
```

There is no intermediate `header + payload` allocation. A conventional buffered TCP write still typically copies data into kernel-managed storage; `writev()` is **not automatically kernel/network zero-copy**.

### Shared broadcast memory

<div class="architecture-diagram" role="region" aria-label="Multiple sockets reference one shared frame header and payload but have separate writev calls and kernel TCP queues" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    subgraph USER["User-space memory"]
        HEADER["Shared compatible WebSocket header<br/>2, 4, or 10 bytes for unmasked frames"]
        PAYLOAD["One immutable payload<br/>All-hands starts in 5 mins!"]
        Q12["fd_12 queue entry<br/>References plus independent cursor"]
        Q45["fd_45 queue entry<br/>References plus independent cursor"]
        Q299["fd_299 queue entry<br/>References plus independent cursor"]
        HEADER -.-> Q12
        HEADER -.-> Q45
        HEADER -.-> Q299
        PAYLOAD -.-> Q12
        PAYLOAD -.-> Q45
        PAYLOAD -.-> Q299
    end
    subgraph KERNEL["Kernel space - separate TCP connection state"]
        K12["Socket 12 send queue"]
        K45["Socket 45 send queue"]
        K299["Socket 299 send queue"]
    end
    Q12 -->|"writev(fd_12, iov, 2)"| K12
    Q45 -->|"writev(fd_45, iov, 2)"| K45
    Q299 -->|"writev(fd_299, iov, 2)"| K299

    classDef shared fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef queue fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef kernel fill:#fef3c7,stroke:#d97706,color:#78350f
    class HEADER,PAYLOAD shared
    class Q12,Q45,Q299 queue
    class K12,K45,K299 kernel
    style USER fill:#f8fafc,stroke:#cbd5e1
    style KERNEL fill:#fffbeb,stroke:#d97706
```

</div>

*Diagram 3: Payload sharing avoids duplicate application buffers. Each recipient still has an independent TCP stream, send queue, and progress cursor.*

A gateway can retain one immutable serialized Protobuf/JSON payload using reference counting, such as Rust `Arc<[u8]>`, C++ shared ownership, or a Go byte slice whose lifetime and immutability are managed correctly.

Each queue entry holds references and its own send offset. For compatible sessions, the descriptors initially point to the **same user-space payload address**. Independent offsets are essential because one socket may have sent 100 bytes while another has sent the whole frame.

### Benefits and boundaries

| Technique | What it saves | What it does not guarantee |
| --- | --- | --- |
| Shared immutable payload | Per-recipient payload duplication in application memory. | Shared TCP buffers or shared TLS ciphertext. |
| `writev(header, payload)` on one socket | Header/body concatenation and, versus two separate writes, an extra syscall. | One call for many sockets, full write completion, or one packet. |
| Shared pre-framed buffer plus `write()` | Repeated frame construction when all recipients use identical bytes. | Elimination of per-socket send work. |
| Batch several complete frames in one socket's vectors | Fewer calls for that socket, within latency/vector limits. | Cross-socket broadcasting with one `writev()`. |

An optional third vector is valid only if its bytes belong to the application or framing protocol. **Do not append an arbitrary batch delimiter between WebSocket frames.** To batch messages, provide complete frames or define a valid application-level batch inside a frame.

### TCP packetization and Nagle

Using two separate calls for a tiny header and a payload can create extra overhead or interact with buffering and Nagle's algorithm. `writev()` presents the pieces together and can help avoid inefficient small writes.

But **TCP is a byte stream**. It does not preserve application write boundaries. MSS, congestion control, buffering, segmentation offload, TLS records, and socket options determine packetization.

`writev()` does not disable Nagle, guarantee one segment, or prevent IP fragmentation by itself. `TCP_NODELAY`, `TCP_CORK`, and `MSG_MORE` are separate tools with their own trade-offs.

## 5. Partial Writes Are Part of the Design

Non-blocking `writev()` can accept only a prefix of the vectors. If it returns a positive count, advance the per-connection cursor by **exactly that many bytes**, even when progress ends inside the header or payload.

```text
flush(connection):
  build vectors from the unsent suffix of queued frames
  attempt non-blocking send

  positive byte count:
    consume exactly that prefix
    release fully sent queue entries
    continue within the connection's fairness budget

  interrupted before progress:
    retry according to the event-loop policy

  EAGAIN or EWOULDBLOCK:
    retain unsent bytes and arrange a writable retry
    return to other connections

  connection failure or unexpected lack of progress:
    report the failure and clean up the connection
```

When the queue drains, disable unnecessary writable notifications to avoid a busy loop. In edge-triggered `epoll`, drain until `EAGAIN` or explicitly schedule continued work if a fairness budget stops the loop earlier.

Use one serialized writer per socket so concurrent tasks cannot scramble frame ordering. Respect `IOV_MAX` and total-byte limits when batching.

Handle `EPIPE` and the possibility of `SIGPIPE`. On Linux, `sendmsg()` with an `iovec` and `MSG_NOSIGNAL` is a common alternative to raw `writev()` for socket writes.

For ordinary buffered writes, successfully accepted bytes no longer need their application buffer for that send. Unsent bytes still do. Asynchronous and explicit zero-copy APIs have additional lifetime/completion rules.

## 6. Further Batching with `io_uring`

Linux introduced `io_uring` in **5.1**, but supported operations, maturity, platform restrictions, and optimizations depend on the actual kernel.

Instead of issuing 300 direct `writev()` syscalls, a gateway can prepare **300 submission queue entries (SQEs)**, each describing one socket operation using `IORING_OP_WRITEV`, then submit the batch.

<div class="architecture-diagram" role="region" aria-label="io_uring batches many independent socket submissions into a ring and reports per-operation completions" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart LR
    APP["Gateway<br/>Shared payload and per-socket cursors"]
    SQ["Submission ring<br/>SQE: writev to fd_12<br/>SQE: writev to fd_45<br/>... 300 operations"]
    ENTER["Batch submission<br/>An io_uring_enter call may submit the batch"]
    KERNEL["Kernel<br/>Independent socket operations"]
    CQ["Completion ring<br/>Per-operation result or error"]
    APP --> SQ --> ENTER --> KERNEL --> CQ
    CQ -->|"Advance cursors, retry, release buffers"| APP

    classDef user fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef ring fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef kernel fill:#fef3c7,stroke:#d97706,color:#78350f
    class APP,ENTER user
    class SQ,CQ ring
    class KERNEL kernel
```

</div>

*Diagram 4: Submission overhead can be amortized across destinations. The kernel still processes separate socket writes.*

Under suitable conditions, one `io_uring_enter()` can submit all 300 queued operations. This is **not a guarantee of one total syscall**: ring size, partial submission, waiting, polling modes, completion handling, and retries affect the count.

Keep payload buffers valid through the required completion point. Descriptor-array lifetime rules vary by submission-stability support; retaining both descriptors and buffers until completion is a conservative starting policy.

Completion results are per operation. Unlike synchronous calls that set `errno`, an `io_uring` CQE reports errors as negative error codes. Handle short writes and failures independently.

Do not submit overlapping unordered sends on the same stream. Serialize or explicitly order per-socket operations. Cancellation and close must not release buffers still owned by in-flight requests.

`io_uring` changes submission mechanics; it does not remove encryption, per-socket TCP state, network bandwidth, or slow-consumer policy.

## 7. Principal-Level Nuance 1: WebSocket Masking and Shareable Frames

RFC 6455 requires:

- **Client-to-server frames are masked** with a fresh unpredictable four-byte masking key.
- **Server-to-client frames must not be masked**.

The client applies XOR masking using that key. The rule protects against intermediary/cache-poisoning attacks; it is not encryption and is not a substitute for TLS.

An unmasked server frame has a **2-, 4-, or 10-byte header**, depending on payload length. For a simple final binary frame, `FIN=1` and opcode `0x2`; a text frame uses opcode `0x1`. Client frames additionally carry the masking key.

Because server frames are unmasked, a gateway can share the same frame bytes across recipients **when their wire representation is compatible**.

That qualification matters:

- Different application versions, authorization views, or personalization may produce different payloads.
- Negotiated extensions may change framing or encoding.
- With `permessage-deflate` context takeover, compression history is connection-specific, so one compressed frame cannot generally be reused across every session.

Group compatible recipients, or share the immutable application payload while constructing per-connection framing/encoding. Unmasked does **not** mean all subscribers always receive identical bytes.

## 8. Principal-Level Nuance 2: Where TLS Terminates

Sharing plaintext does not imply sharing ciphertext.

If the gateway terminates TLS with OpenSSL/BoringSSL, each connection has its own encryption state: traffic keys, sequence numbers, and derived nonces. For AES-GCM, the TLS records are connection-specific even when their application plaintext matches. TLS may also negotiate other cipher suites.

Do **not** call raw `writev()` on an ordinary user-space TLS connection's underlying socket expecting the TLS library to encrypt it. Use the library's supported write path; bypassing it can emit plaintext and corrupt the TLS stream.

### Option A: terminate TLS at an edge proxy

```text
Client -- WSS/TLS --> Envoy or another edge proxy
       -- internal plaintext WebSocket stream --> Gateway
```

The gateway can use socket gather writes on its plaintext side, while the proxy performs per-client encryption.

A dedicated TLS sidecar is another possible boundary. The proxy-to-gateway hop must meet the deployment's security requirements: plaintext may be acceptable on a protected local hop, while remote hops may require re-encryption or mTLS.

The proxy still maintains the client-facing connection and incurs TLS work. Moving that work is not eliminating it.

### Option B: use Linux kernel TLS

```text
User-space TLS handshake
  -> Configure supported kTLS transmit state
  -> Gateway supplies plaintext buffers
  -> Kernel or supported NIC offload encrypts per connection
```

With transmit-side kTLS configured, the TLS record data path moves into the kernel. Plaintext socket writes, including supported vectored paths, can then be encrypted on egress.

The handshake remains in user space. Cipher/version support, library integration, key updates, and NIC offload capabilities must be verified. kTLS does **not** automatically imply hardware offload or zero-copy.

These are architectural options, not an assertion that Slack uses either particular arrangement.

## 9. Principal-Level Nuance 3: Slow Consumers and Head-of-Line Protection

Suppose 299 recipients are on fast networks and one enters a subway tunnel.

Its TCP send queue eventually fills. A non-blocking write may first accept a short prefix; once no further progress is possible, it returns `EAGAIN` or `EWOULDBLOCK`.

**The gateway never blocks all recipients waiting for that socket.**

<div class="architecture-diagram" role="region" aria-label="Slow-consumer flow showing fast delivery, bounded queueing, disconnect on overflow, and durable delta-sync recovery" tabindex="0" markdown="1">

```mermaid
%%{init: {"flowchart": {"useMaxWidth": false}}}%%
flowchart TB
    MESSAGE["One shared broadcast payload"]
    FAST["299 fast sessions<br/>Send progresses; release references"]
    SLOW["One slow session<br/>Partial write or EAGAIN"]
    QUEUE["Bounded outbound queue<br/>Payload references and unsent cursors"]
    LIMIT{"Within byte, message,<br/>and age limits?"}
    RETRY["Retry when writable<br/>Without blocking other sessions"]
    CLOSE["Overflow policy<br/>Disconnect and clean up safely"]
    RECONNECT["Client reconnects with backoff<br/>Reauthenticate and restore subscriptions"]
    HISTORY["Delta sync from durable history<br/>Resume cursor and deduplicate overlap"]
    MESSAGE --> FAST
    MESSAGE --> SLOW --> QUEUE --> LIMIT
    LIMIT -->|"Yes"| RETRY
    RETRY -->|"Still blocked"| QUEUE
    LIMIT -->|"No"| CLOSE --> RECONNECT --> HISTORY

    classDef fast fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef slow fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef recovery fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class MESSAGE,FAST fast
    class SLOW,QUEUE,LIMIT slow
    class RETRY,CLOSE,RECONNECT,HISTORY recovery
```

</div>

*Diagram 5: Slow-consumer isolation bounds gateway memory; durable history makes an intentional disconnect recoverable.*

Place an entry referencing the shared payload into that session's bounded ring buffer. Example limits are **256 pending messages or 512 KB**, enforced as both message-count and logical-byte caps. Add an age limit and a gateway-wide budget.

A slow recipient pins shared payloads after fast recipients finish. Reference counting avoids duplicate payload copies, but it does not make retained memory disappear.

Provisioning 512 KB eagerly for every one of 50,000 sessions would be roughly **25 GB**, before baseline connection memory. Prefer bounded queues that grow on demand and enforce aggregate retention limits; account for unique retained payloads and per-session queue metadata.

### Overflow and reconnect

On overflow, disconnect according to the application's policy. A WebSocket close handshake is best effort and time-bounded; do not wait indefinitely on the same blocked transport.

For ordinary synchronous I/O, clean up the socket and release queue references. For asynchronous sends, coordinate cancellation/completions before freeing buffers.

The client must be designed to reconnect with backoff and jitter, reauthenticate, restore subscriptions, and fetch missed durable messages. ScyllaDB is one possible history store, not a protocol requirement.

An illustrative application endpoint is:

```http
GET /channels/history?after=last_seen_id
```

Use a cursor appropriate to the channel's ordering, authorization, pagination, and retention model. `last_seen_id` is not automatically a safe cursor unless its semantics are defined.

Coordinate delta sync with live subscription so messages arriving during recovery are neither lost nor misordered. Overlap replay with live delivery where needed and deduplicate using stable message IDs.

Ephemeral events, such as typing indicators, may instead be dropped or coalesced. Durable messages should remain recoverable from history.

## 10. Put the Optimization in Perspective

For 300 recipients and a 500-byte payload:

```text
Naive per-recipient concatenation:
  ~300 payload copies and 300 packet allocations per message
  ~300 write calls per message, before retries

Shared header/body plus writev:
  One shared payload, small per-recipient references/cursors
  ~300 writev calls per message, before retries

Two separate writes per recipient:
  ~600 calls per message, before retries

io_uring submission batching:
  ~300 independent socket operations
  Potentially far fewer submission syscalls
```

For this uncompressed 500-byte binary frame, the unmasked header is **4 bytes**. Application bytes transmitted to 300 recipients are about:

```text
300 x (500 + 4) = 151,200 bytes per message
20 messages/sec x 151,200 ~= 3.0 MB/sec
```

That excludes TCP/IP, TLS, retransmissions, acknowledgments, and other channels. **Sharing RAM does not reduce the required unicast payload bandwidth.**

Measure connection count, event-loop delay, queue bytes/age, short writes, `EAGAIN`, allocations, CPU, TLS cost, syscalls, egress bandwidth, and slow-consumer disconnect/recovery rates.

The design succeeds when it combines:

- **Gateway-level hub subscriptions** to reduce upstream fan-out.
- **Non-blocking I/O and fair scheduling** to isolate connections.
- **Immutable shared buffers and gather writes** to avoid unnecessary copies.
- **Correct framing, TLS, and partial-write handling** to preserve the byte stream.
- **Bounded queues and durable cursor-based recovery** to survive slow consumers and failures.

`writev()` is one useful tool inside that architecture, not a replacement for the architecture.

## References

- [Linux `writev()` manual](https://man7.org/linux/man-pages/man2/readv.2.html)
- [Linux `epoll` manual](https://man7.org/linux/man-pages/man7/epoll.7.html)
- [Linux TCP semantics](https://man7.org/linux/man-pages/man7/tcp.7.html)
- [RFC 6455: WebSocket framing and masking](https://www.rfc-editor.org/rfc/rfc6455.html#section-5)
- [RFC 7692: WebSocket compression extensions](https://www.rfc-editor.org/rfc/rfc7692.html)
- [`io_uring_prep_writev()`](https://man7.org/linux/man-pages/man3/io_uring_prep_writev.3.html)
- [Linux kernel TLS documentation](https://docs.kernel.org/networking/tls.html)

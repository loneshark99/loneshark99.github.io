---
layout: post
title: "System Design: The Common Architecture Pattern"
description: "A visual blueprint of the standard scalable backend architecture—from edge and stateless services to synchronous storage, asynchronous queues, and end-to-end observability."
date: 2026-12-11 16:30:00 -0800
categories: [system-design, architecture]
tags: [system-design, architecture, scalability, caching, queues, observability, interview-prep]
---

# System Design: The Common Architecture Pattern

Most production web backends—and almost every system design interview starting point—converge on the same core blueprint. Before reaching for exotic topologies, it helps to have this baseline mental model down cold:

![System Design: Common Pattern]({{ '/assets/images/system-design-common-pattern.png' | relative_url }})

---

## Layer-by-Layer Breakdown

### 1. Clients
Web browsers, mobile apps, and external API consumers originate requests. Keep them decoupled from internal topology so backend components can scale, move, or fail over without client changes.

### 2. Edge *(Optional: DNS / CDN)*
- **DNS** routes users to the nearest healthy region or endpoint.
- **CDN** caches static assets and cacheable API responses close to the user, cutting latency and absorbing read traffic before it ever hits your origin servers.

### 3. Load Balancer / API Gateway
The single entry point into your backend tier:
- Distributes traffic across healthy service instances and performs health checks.
- Handles cross-cutting edge concerns: TLS termination, authentication/authorization, rate limiting, and request routing.

### 4. Stateless Service Instances
Your core application tier runs horizontally scalable, **stateless** instances. Because no user session or durable state is pinned to a single machine, any instance can handle any request—and you can add or replace instances cleanly during traffic spikes or deployments.

### 5. Synchronous Data Path *(Left Branch)*
Used when the caller needs an immediate, consistent response:
- **Cache** (e.g., Redis, Memcached): serves hot reads in sub-millisecond time and shields the database from repetitive queries.
- **Database** (SQL or NoSQL): the system of record for durable, structured application state.
- **Storage / Index *(Optional)***: object storage (blob/S3) for large files and media, or a search index (Elasticsearch/OpenSearch) for full-text and faceted queries.

### 6. Asynchronous Path *(Right Branch)*
Used when work does not need to block the user's request—sending emails, generating thumbnails, updating analytics, or fanning out events:
- **Queue / Stream** (e.g., Service Bus, SQS, Kafka): buffers bursts of work, decouples producers from consumers, and provides retry/dead-letter semantics.
- **Workers**: background consumers that scale independently of the request-serving tier to process jobs at their own pace.

### 7. Observability Surrounds Everything
Observability is not a box you bolt on at the end—it wraps every layer from edge to worker:
- **Metrics:** low-overhead numerical signals (latency percentiles, throughput, error rates, saturation) for dashboards and alerting.
- **Logs:** structured event records for investigating specific failures and audit trails.
- **Tracing:** distributed request IDs that follow a single call across gateway, services, caches, databases, and async workers to pinpoint bottlenecks.

---

## When to Add Each Layer

| Layer | Add it when... | Skip it initially if... |
| --- | --- | --- |
| **CDN / Edge** | Users are geographically distributed or you serve heavy static/media assets | Traffic is internal or single-region and lightweight |
| **Cache** | Read-to-write ratio is high and database latency/CPU is becoming a bottleneck | Your database already handles the load comfortably |
| **Storage / Search Index** | You store large binary blobs or need full-text/fuzzy search | Relational or document queries cover all access patterns |
| **Queue + Workers** | Tasks are slow, failure-prone, bursty, or don't belong in the request/response path | Every operation completes quickly and synchronously |
| **Metrics, Logs, Tracing** | **Always**—from day one in production | Never skip in production |

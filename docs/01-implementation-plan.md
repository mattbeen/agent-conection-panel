# Node Control Plane — Implementation Plan

## Overview

The Node control plane is the user-facing orchestration layer between browser/SDK clients and a Python agent worker. It handles authentication, run lifecycle management, real-time event streaming, and approval workflows. Kafka decouples the two services; Postgres is the shared durable store.

---

## Architecture Summary

```
Browser/SDK
    │
    ▼
┌──────────────────────────────┐
│  Node Control Plane (NestJS) │
│  ┌────────┐  ┌────────────┐ │
│  │ API    │  │ Kafka      │ │
│  │ Layer  │  │ Consumers  │ │
│  └───┬────┘  └─────┬──────┘ │
│      │              │        │
│  ┌───▼──────────────▼──┐    │
│  │   Service Layer      │    │
│  │  (Thread, Run,       │    │
│  │   Stream, Approval,  │    │
│  │   Quota)             │    │
│  └───┬──────────────┬───┘    │
│      │              │        │
│  ┌───▼───┐    ┌─────▼─────┐ │
│  │Drizzle│    │ KafkaJS   │ │
│  │  (PG) │    │ Producer  │ │
│  └───────┘    └───────────┘ │
└──────────────────────────────┘
    │                │
    ▼                ▼
 Postgres          Kafka
    ▲                │
    │                ▼
┌──────────────────────────────┐
│  Python Agent Worker         │
│  (out of scope)              │
└──────────────────────────────┘
```

---

## Technology Stack

| Component        | Choice                          |
| ---------------- | ------------------------------- |
| Framework        | NestJS                          |
| Language         | TypeScript (strict)             |
| ORM              | Drizzle ORM                     |
| Database         | PostgreSQL                      |
| Kafka client     | KafkaJS                         |
| API validation   | Zod                             |
| Kafka validation | AJV (JSON Schema)              |
| Auth             | WorkOS/Auth.js + RS256 JWT      |
| Real-time        | SSE (default), WebSocket (opt.) |
| Multi-instance   | Sticky LB + Kafka consumer groups |

---

## Kafka Topics

| Topic                  | Node Role | Partition Key | Purpose                        |
| ---------------------- | --------- | ------------- | ------------------------------ |
| `agent.run.requested`  | Producer  | `thread_id`   | Trigger new runs               |
| `agent.run.events`     | Consumer  | `thread_id`   | Streaming progress events      |
| `agent.run.results`    | Consumer  | `thread_id`   | Final run outcomes             |
| `agent.run.approvals`  | Both      | `thread_id`   | Approval requests & responses  |
| `agent.run.admin`      | Producer  | `run_id`      | Cancel / admin commands        |
| `agent.deadletter`     | Producer  | —             | Failed message processing      |

Consumer group ID: `node-control-plane`

---

## Run State Machine

```
queued ──► running ──► waiting_approval ──► running (resumed)
  │            │              │
  │            │              ├──► cancelling ──► cancelled
  │            │              │
  │            ├──► cancelling ──► cancelled
  │            ├──► completed
  │            └──► failed
  │
  └──► cancelled
```

### Transition Rules

| From              | Allowed To                                    |
| ----------------- | --------------------------------------------- |
| `queued`          | `running`, `cancelled`                        |
| `running`         | `waiting_approval`, `cancelling`, `completed`, `failed` |
| `waiting_approval`| `running`, `cancelling`, `cancelled`          |
| `cancelling`      | `cancelled` (only — cancelling always wins)   |
| `completed`       | — (terminal)                                  |
| `failed`          | — (terminal)                                  |
| `cancelled`       | — (terminal)                                  |

All transitions enforced with `WHERE status = $expected` for idempotency.

---

## Database Schema (Shared with Python Worker)

### Tables

7 tables total. Node and worker share the same Postgres instance with clear read/write ownership.

#### `threads`

| Column       | Type         | Notes                    |
| ------------ | ------------ | ------------------------ |
| `id`         | uuid/text    | PK                       |
| `tenant_id`  | text         | Required, indexed        |
| `user_id`    | text         | Creator                  |
| `title`      | text         | Optional                 |
| `status`     | text         | `active`, `archived`     |
| `created_at` | timestamptz  | Required                 |
| `updated_at` | timestamptz  | Required                 |

#### `runs`

| Column          | Type         | Notes                                  |
| --------------- | ------------ | -------------------------------------- |
| `id`            | uuid/text    | PK                                     |
| `thread_id`     | text         | FK → threads, indexed                  |
| `tenant_id`     | text         | Required, indexed                      |
| `user_id`       | text         | Requested by                           |
| `status`        | text         | State machine values                   |
| `agent_profile` | text         | `code-agent`, `research-agent`, etc.   |
| `checkpoint_ns` | text         | Optional                               |
| `workspace_id`  | text         | Run/thread workspace                   |
| `started_at`    | timestamptz  | Nullable                               |
| `completed_at`  | timestamptz  | Nullable                               |
| `error_code`    | text         | Nullable                               |
| `error_message` | text         | Nullable                               |
| `created_at`    | timestamptz  | Required                               |
| `updated_at`    | timestamptz  | Required                               |

#### `run_events`

| Column       | Type         | Notes                    |
| ------------ | ------------ | ------------------------ |
| `id`         | uuid/text    | PK                       |
| `run_id`     | text         | Indexed                  |
| `thread_id`  | text         | Indexed                  |
| `event_type` | text         | Indexed                  |
| `sequence`   | bigint       | Monotonic per run        |
| `payload`    | jsonb        | Full normalized event    |
| `created_at` | timestamptz  | Required                 |

#### `approvals`

| Column               | Type         | Notes                              |
| -------------------- | ------------ | ---------------------------------- |
| `id`                 | uuid/text    | PK                                 |
| `run_id`             | text         | Indexed                            |
| `tenant_id`          | text         | Required                           |
| `action_type`        | text         | e.g. `send_email`, `api_call`      |
| `summary`            | text         | User-facing                        |
| `status`             | text         | `pending`, `approved`, `rejected`, `expired` |
| `requested_at`       | timestamptz  | Required                           |
| `resolved_at`        | timestamptz  | Nullable                           |
| `resolved_by`        | text         | Nullable                           |
| `resolution_payload` | jsonb        | Optional overrides                 |

#### `artifacts`

| Column        | Type         | Notes                          |
| ------------- | ------------ | ------------------------------ |
| `id`          | uuid/text    | PK                             |
| `run_id`      | text         | Indexed                        |
| `thread_id`   | text         | Indexed                        |
| `kind`        | text         | `file`, `report`, `image`, `patch` |
| `storage_uri` | text         | Object storage path            |
| `metadata`    | jsonb        | Size, mime type, hash          |
| `created_at`  | timestamptz  | Required                       |

#### `quotas`

| Column             | Type    | Notes                          |
| ------------------ | ------- | ------------------------------ |
| `id`               | uuid    | PK                             |
| `tenant_id`        | text    | Unique, indexed                |
| `credit_balance`   | bigint  | Current credits                |
| `max_concurrent`   | int     | Max concurrent runs            |
| `run_limit`        | bigint  | Total run limit                |
| `token_cap`        | bigint  | Hard token cap                 |
| `approval_limit`   | int     | Max approvals                  |
| `updated_at`       | timestamptz | Required                    |

#### `tenant_usage`

| Column              | Type         | Notes                       |
| ------------------- | ------------ | --------------------------- |
| `id`                | uuid         | PK                          |
| `tenant_id`         | text         | Indexed                     |
| `period`            | text         | e.g. `2026-04`              |
| `runs_started`      | bigint       | Count                       |
| `tokens_consumed`   | bigint       | Input + output              |
| `credits_consumed`  | bigint       | Total credits burned        |
| `approvals_created` | bigint       | Count                       |
| `updated_at`        | timestamptz  | Required                    |

Unique constraint on `(tenant_id, period)`.

### Write Ownership

| Table          | Node                    | Worker                     |
| -------------- | ----------------------- | -------------------------- |
| `threads`      | INSERT, UPDATE          | —                          |
| `runs`         | INSERT, UPDATE status   | UPDATE status (terminal)   |
| `run_events`   | —                       | INSERT                     |
| `approvals`    | INSERT, UPDATE (resolve)| INSERT (request)           |
| `artifacts`    | —                       | INSERT                     |
| `quotas`       | UPDATE (decrement)      | —                          |
| `tenant_usage` | UPDATE (increment)      | UPDATE (token counts)      |

### Recommended Indexes

- `runs(thread_id, created_at)`
- `runs(tenant_id, status)`
- `run_events(run_id, sequence)`
- `approvals(run_id, status)`
- `artifacts(thread_id, kind)`

### Row-Level Security (RLS)

Enable RLS on all tenant-scoped tables. The application sets `app.current_tenant_id` on each connection via `SET LOCAL`.

```sql
-- Enable RLS
ALTER TABLE threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_usage ENABLE ROW LEVEL SECURITY;

-- Example policy for threads (same pattern for all tables)
CREATE POLICY tenant_isolation ON threads
  USING (tenant_id = current_setting('app.current_tenant_id'))
  WITH CHECK (tenant_id = current_setting('app.current_tenant_id'));

-- App sets tenant context per request
SET LOCAL app.current_tenant_id = 'tenant_123';
```

Drizzle executes `SET LOCAL app.current_tenant_id` at the start of each request transaction, sourced from the authenticated JWT claims. This provides defense-in-depth — even if application code omits a `WHERE tenant_id =` filter, RLS prevents cross-tenant access.

---

## Event Schemas

### Common Envelope

All Kafka events share this envelope:

```json
{
  "eventId": "uuid",
  "eventType": "run.requested",
  "eventVersion": 1,
  "occurredAt": "2026-04-05T00:00:00Z",
  "tenantId": "tenant_123",
  "userId": "user_123",
  "threadId": "thread_123",
  "runId": "run_123",
  "correlationId": "corr_123",
  "producer": "node-control-plane",
  "payload": {}
}
```

### Event Types

| Event Type           | Topic                  | Producer | Payload Summary                                    |
| -------------------- | ---------------------- | -------- | -------------------------------------------------- |
| `run.requested`      | `agent.run.requested`  | Node     | message, agentProfile, workspaceId, priority       |
| `run.started`        | `agent.run.events`     | Worker   | —                                                  |
| `message.delta`      | `agent.run.events`     | Worker   | role, delta, sequence                              |
| `tool.started`       | `agent.run.events`     | Worker   | toolName, toolCallId, args                         |
| `tool.finished`      | `agent.run.events`     | Worker   | toolName, toolCallId, status, durationMs           |
| `approval.required`  | `agent.run.approvals`  | Worker   | approvalId, actionType, summary, expiresAt         |
| `approval.resolved`  | `agent.run.approvals`  | Node     | approvalId, decision, resolvedBy, resolvedAt       |
| `run.completed`      | `agent.run.results`    | Worker   | status, finalMessageId, usage                      |
| `run.failed`         | `agent.run.results`    | Worker   | status, errorCode, retryable, message              |
| `run.cancelled`      | `agent.run.results`    | Worker   | status                                             |

---

## API Endpoints

### Public API (v1)

| Method | Path                                    | Purpose                    | Response  |
| ------ | --------------------------------------- | -------------------------- | --------- |
| POST   | `/v1/threads`                           | Create thread              | 201       |
| GET    | `/v1/threads/:threadId`                 | Get thread                 | 200       |
| POST   | `/v1/threads/:threadId/messages`        | Create run                 | 202       |
| GET    | `/v1/runs/:runId`                       | Get run status             | 200       |
| GET    | `/v1/runs/:runId/events`                | Get historical events      | 200       |
| GET    | `/v1/runs/:runId/stream`                | SSE stream                 | 200 (SSE) |
| POST   | `/v1/runs/:runId/cancel`                | Cooperative cancel         | 200       |
| POST   | `/v1/approvals/:approvalId/resolve`     | Approve/reject             | 200       |

### Request/Response Examples

**POST /v1/threads/:threadId/messages**

Request:
```json
{
  "message": "Analyze this codebase",
  "agentProfile": "code-agent",
  "metadata": { "source": "web" }
}
```

Response (202):
```json
{
  "runId": "run_123",
  "threadId": "thread_123",
  "status": "queued"
}
```

**GET /v1/runs/:runId/stream**

SSE format:
```
event: run.started
id: 1
data: {}

event: message.delta
id: 12
data: {"role":"assistant","delta":"First chunk"}

event: tool.started
id: 13
data: {"toolName":"search_web","toolCallId":"tool_123"}

:heartbeat

event: run.completed
id: 50
data: {"status":"completed"}
```

`id` is the sequence number for `Last-Event-ID` reconnection.

**POST /v1/approvals/:approvalId/resolve**

Request:
```json
{
  "decision": "approved",
  "resolutionPayload": { "override": false }
}
```

---

## Security

| Concern              | Implementation                                                    |
| -------------------- | ----------------------------------------------------------------- |
| Authentication       | RS256 JWT on every request via NestJS guard                       |
| Session management   | Short-lived access tokens (15m), stateless (no revocation store)  |
| Tenant isolation     | `tenant_id` filter on every DB query and Kafka event routing      |
| Event redaction      | Normalization layer strips internal fields before SSE             |
| Admin protection     | Elevated role/scope required for admin endpoints                  |
| Rate limiting        | On login and API endpoints                                        |

---

## Quota & Billing

Credit-based wallet model: `1 run = 10 credits base + tokens/1000 credits`.

| Meter            | Unit                    | Enforcement | Trigger                    |
| ---------------- | ----------------------- | ----------- | -------------------------- |
| Runs             | Per run started         | Hard        | Reject if quota exceeded   |
| Tokens           | Input + output per run  | Soft + Hard | Warn 80%/90%, reject cap   |
| Concurrent runs  | Active per tenant/user  | Hard        | Reject new runs at limit   |
| Approvals        | Per approval request    | Soft + Hard | Warn 80%, reject 100%      |

Enforcement happens at Node before publishing to Kafka (fail-fast, 429 response).

---

## Implementation Phases

### Dependency Graph & Parallelism

```
Phase 1: Scaffolding
   │
   ▼
Phase 2: Auth & Tenant Isolation
   │
   ├──────────────────┬──────────────────┐
   ▼                  ▼                  ▼
Phase 3:           Phase 4:          Phase 8:
Thread & Run       Kafka Consumers   Quota & Billing
Services           & Event Routing   Enforcement
   │                  │                  │
   └────────┬─────────┘                  │
            ▼                            │
         Phase 5: SSE Streaming          │
            │                            │
            ├──────────┬─────────────────┘
            ▼          ▼
         Phase 6:   Phase 7:
         Approvals  Cancellation
            │          │
            └────┬─────┘
                 ▼
         Phase 9: Multi-Instance
                 │
                 ▼
         Phase 10: Hardening
```

| Phase | Depends On | Can Parallel With |
| ----- | ---------- | ----------------- |
| 1. Scaffolding | — | — (must be first) |
| 2. Auth & Tenant | 1 | — (must be second) |
| 3. Thread & Run Services | 2 | **4, 8** |
| 4. Kafka Consumers | 2 | **3, 8** |
| 5. SSE Streaming | 3, 4 | — (needs both) |
| 6. Approval Workflow | 5 | **7** |
| 7. Cooperative Cancellation | 5 | **6** |
| 8. Quota & Billing | 2 | **3, 4** |
| 9. Multi-Instance | 6, 7, 8 | — (needs all features) |
| 10. Hardening | 9 | — (must be last) |

**Parallel work windows:**
- **Window A (after Phase 2):** Phases 3 + 4 + 8 can all be built simultaneously by different developers or subagents.
- **Window B (after Phase 5):** Phases 6 + 7 can be built simultaneously.

**Critical path:** 1 → 2 → 3/4 → 5 → 6/7 → 9 → 10

### Phase 1: Project Scaffolding & Core Infrastructure

**Goal:** NestJS project with Drizzle, KafkaJS, and config wired up.

1. Initialize NestJS project with TypeScript strict mode
2. Configure project structure (modules, shared libs)
3. Set up Drizzle ORM with Postgres connection
4. Define all 7 table schemas in Drizzle (type layer only — tables already exist, no migrations)
5. Set up KafkaJS producer and consumer modules
7. Configure environment/config module (database, Kafka, JWT)

**Deliverables:** Running NestJS app, DB migrations applied, Kafka connected.

**Database:** Shared Postgres instance already running via Docker.
```
DATABASE_URL=postgresql://node_role:node_secret@localhost:5432/agent_worker
```

**Kafka:** Already running. Node uses a separate consumer group from the worker.
```
KAFKA_BOOTSTRAP_SERVERS=localhost:9094
KAFKA_CONSUMER_GROUP=node-control-plane   # Worker uses: agent-worker
```

Node connects to the same `agent_worker` database as the Python worker using a dedicated `node_role` Postgres role. Drizzle migrations must be additive — never drop or alter tables/columns owned by the worker.

### Phase 2: Authentication & Tenant Isolation

**Goal:** Every request authenticated and tenant-scoped.

1. Implement JWT verification guard (RS256, public key validation)
2. Extract `userId`, `tenantId` from token claims
3. Create tenant-scoping middleware/interceptor for DB queries
4. Implement rate limiting on auth endpoints
5. Create `TenantContext` injectable for propagating tenant info

**Deliverables:** Auth guard active on all routes, tenant isolation enforced.

### Phase 3: Thread & Run Services

**Goal:** CRUD for threads and runs, run creation publishes to Kafka.

1. Thread module: `POST /v1/threads`, `GET /v1/threads/:threadId`
2. Run module: `GET /v1/runs/:runId`, `GET /v1/runs/:runId/events`
3. `POST /v1/threads/:threadId/messages` — create run record, publish `run.requested` to Kafka
4. Implement run state machine with guarded transitions (`WHERE status = $expected`)
5. Zod validation pipes for all request bodies
6. Kafka producer service with idempotent publishing (eventId dedup)

**Deliverables:** Threads and runs CRUD working, run creation triggers Kafka event.

### Phase 4: Kafka Consumers & Event Routing

**Goal:** Node consumes worker events and routes them internally.

1. Consumer for `agent.run.events` — parse, validate (AJV), route to stream service
2. Consumer for `agent.run.results` — persist terminal state to `runs` table, route to stream service
3. Consumer for `agent.run.approvals` (`approval.required`) — create approval record, route to stream service
4. Tenant validation on every consumed event before routing
5. Dead letter handling — failed processing goes to `agent.deadletter`
6. Idempotency checks on all consumers (duplicate event detection)
7. Use `eachBatch` for backpressure control — process events in batches with configurable concurrency
8. Explicit retry strategy: 3 retries with exponential backoff per event, then route to `agent.deadletter` with original event + error metadata

**Retry + Dead Letter pattern:**
```
Event received
  → Validate (AJV) — invalid → deadletter immediately
  → Process — failure → retry (3x, exponential backoff)
  → All retries exhausted → deadletter with error context
  → Success → commit offset
```

**Deliverables:** All three consumer topics active, events routed to services.

### Phase 5: SSE Streaming

**Goal:** Clients receive real-time events via SSE with reconnection support.

1. `GET /v1/runs/:runId/stream` — SSE endpoint
2. Connection manager: map of `runId → Set<SSE connections>`
3. Live path: Kafka consumer events → connection manager → SSE push
4. Reconnection path: `Last-Event-ID` → query `run_events` for catchup → switch to live
5. Heartbeat comments (`:heartbeat\n\n`) on interval to keep connections alive
6. Event normalization/redaction layer — strip internal fields, stable client schema
7. Connection cleanup on client disconnect

**Deliverables:** SSE streaming working end-to-end with reconnection.

### Phase 6: Approval Workflow

**Goal:** Full approval lifecycle — surface, resolve, resume.

1. `POST /v1/approvals/:approvalId/resolve` endpoint
2. Validate approver permissions (tenant + role check)
3. Update `approvals` row (idempotent — only if `status = pending`)
4. Publish `approval.resolved` event to `agent.run.approvals`
5. Surface `approval.required` events to client via SSE
6. Handle approval expiry (optional: background job to expire stale approvals)

**Deliverables:** Approval flow working end-to-end.

### Phase 7: Cooperative Cancellation

**Goal:** Cancel runs with two-phase cooperative flow.

1. `POST /v1/runs/:runId/cancel` endpoint
2. Transition run status to `cancelling` (guard: only from `running` or `waiting_approval`)
3. Short-circuit: if status is `queued`, transition directly to `cancelled`
4. Publish cancellation event to `agent.run.admin`
5. Consumer logic: when `run.completed` or `run.failed` arrives for a `cancelling` run, drop it
6. Only `run.cancelled` from worker transitions `cancelling` → `cancelled`

**Deliverables:** Cooperative cancellation working.

### Phase 8: Quota & Billing Enforcement

**Goal:** Credit-based quota checks before run creation.

1. Quota service: check credit balance, concurrent run count, approval count
2. Pre-publish guard in run creation flow — reject with 429 if over limit
3. Credit deduction on run start (10 base credits)
4. Token usage tracking: consume `run.completed` usage data, update `tenant_usage`
5. Soft warning events at 80%/90% thresholds
6. Concurrent run counting: `SELECT COUNT(*) FROM runs WHERE tenant_id = ? AND status IN ('queued','running','waiting_approval')`

**Deliverables:** Quota enforcement active, usage tracked.

### Phase 9: Multi-Instance Support

**Goal:** Horizontal scaling with SSE affinity.

1. Sticky session configuration (Nginx `ip_hash` / cookie-based) ensures SSE connections are routed to the same Node instance
2. Kafka consumer group `node-control-plane` automatically partitions across instances
3. If a Kafka event arrives on an instance with no matching SSE connection, discard it (sticky routing guarantees affinity)
4. Kafka consumer group rebalancing handled by KafkaJS

**Deliverables:** Multiple Node instances can serve SSE for any run.

### Phase 10: Hardening & Observability

**Goal:** Production readiness.

1. Structured logging (request IDs, correlation IDs, tenant context)
2. Health check endpoints (`/health`, `/ready`)
3. Graceful shutdown:
   - Stop accepting new HTTP connections
   - Drain active SSE connections (send final `event: shutdown` then close)
   - Commit Kafka consumer offsets and disconnect consumers
   - Close DB connection pool
   - Exit after drain timeout (configurable, default 30s)
4. Error handling: global exception filter with safe error responses
5. Kafka consumer error handling with retry + dead letter
6. Prometheus metrics via `@nestjs/prometheus`:
   - `http_request_duration_seconds` — request latency histogram
   - `kafka_consumer_lag` — consumer group lag per topic/partition
   - `sse_active_connections` — gauge of open SSE connections
   - `quota_utilization_ratio` — per-tenant quota usage
   - `run_state_transitions_total` — counter by from/to status
   - Exposed at `GET /metrics`

**Deliverables:** Production-ready service with observability.

---

## Project Structure

```
agent-panel/
├── src/
│   ├── main.ts                          # Bootstrap
│   ├── app.module.ts                    # Root module
│   │
│   ├── config/
│   │   └── config.module.ts             # Env/config
│   │
│   ├── auth/
│   │   ├── auth.module.ts
│   │   ├── auth.guard.ts                # RS256 JWT guard
│   │   └── tenant.decorator.ts          # @Tenant() param decorator
│   │
│   ├── db/
│   │   ├── db.module.ts
│   │   ├── schema.ts                    # All Drizzle table definitions
│   │   └── migrations/
│   │
│   ├── kafka/
│   │   ├── kafka.module.ts
│   │   ├── kafka.producer.ts            # Typed producer
│   │   ├── consumers/
│   │   │   ├── run-events.consumer.ts
│   │   │   ├── run-results.consumer.ts
│   │   │   └── approvals.consumer.ts
│   │   └── schemas/                     # AJV JSON schemas
│   │
│   ├── threads/
│   │   ├── threads.module.ts
│   │   ├── threads.controller.ts
│   │   └── threads.service.ts
│   │
│   ├── runs/
│   │   ├── runs.module.ts
│   │   ├── runs.controller.ts
│   │   ├── runs.service.ts
│   │   └── run-state-machine.ts         # Transition logic
│   │
│   ├── stream/
│   │   ├── stream.module.ts
│   │   ├── stream.controller.ts         # SSE endpoint
│   │   ├── stream.service.ts            # Connection manager
│   │   └── event-normalizer.ts          # Redaction + normalization
│   │
│   ├── approvals/
│   │   ├── approvals.module.ts
│   │   ├── approvals.controller.ts
│   │   └── approvals.service.ts
│   │
│   ├── quotas/
│   │   ├── quotas.module.ts
│   │   └── quotas.service.ts
│   │
│   └── shared/
│       ├── events/
│       │   ├── envelope.ts              # Common event envelope type
│       │   └── event-types.ts           # All event type definitions
│       ├── validation/
│       │   └── zod-pipe.ts              # Zod validation pipe
│       └── filters/
│           └── global-exception.filter.ts
│
├── drizzle.config.ts
├── package.json
├── tsconfig.json
└── .env.example
```

---

## Key Design Decisions Reference

1. **SSE over WebSocket by default** — simpler, sufficient for unidirectional streaming.
2. **Kafka partitioned by `thread_id`** — preserves ordering, prevents checkpoint corruption.
3. **One active run per thread** — enforced by checkpoint model.
4. **Cancelling always wins** — once `cancelling`, only `cancelled` is valid.
5. **Node never writes `run_events`** — worker owns the execution audit log.
6. **Fail-fast quotas** — checked before Kafka publish, not after.
7. **Event normalization** — raw Kafka events are never exposed to clients.
8. **Idempotent everything** — `WHERE status = expected` on transitions, `eventId` dedup on publish.

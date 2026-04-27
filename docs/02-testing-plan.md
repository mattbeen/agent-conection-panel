# Node Control Plane — Testing & Debugging Plan

## Overview

This plan covers unit tests, integration tests, and end-to-end validation for the control plane. The goal is to verify every critical path: auth, CRUD, Kafka pub/sub, SSE streaming, state machine transitions, approval workflows, cancellation, and quota enforcement.

---

## Test Stack

| Tool | Purpose |
| ---- | ------- |
| Jest | Unit + integration test runner (ships with NestJS) |
| `@nestjs/testing` | NestJS test module builder for DI-aware tests |
| Supertest | HTTP endpoint testing |
| Testcontainers | Disposable Postgres + Kafka for integration tests |
| EventEmitter2 | Mock/spy for event-based tests |

---

## Test Categories

### 1. Unit Tests

Isolated logic with mocked dependencies. Fast, no I/O.

#### 1.1 Run State Machine (`run-state-machine.spec.ts`)

| Test | Input | Expected |
| ---- | ----- | -------- |
| Valid: queued → running | `assertTransition('queued', 'running')` | No throw |
| Valid: queued → cancelled | `assertTransition('queued', 'cancelled')` | No throw |
| Valid: running → cancelling | `assertTransition('running', 'cancelling')` | No throw |
| Valid: running → completed | `assertTransition('running', 'completed')` | No throw |
| Valid: running → failed | `assertTransition('running', 'failed')` | No throw |
| Valid: running → waiting_approval | `assertTransition('running', 'waiting_approval')` | No throw |
| Valid: waiting_approval → running | `assertTransition('waiting_approval', 'running')` | No throw |
| Valid: waiting_approval → cancelling | `assertTransition('waiting_approval', 'cancelling')` | No throw |
| Valid: cancelling → cancelled | `assertTransition('cancelling', 'cancelled')` | No throw |
| Invalid: cancelling → completed | `assertTransition('cancelling', 'completed')` | BadRequestException |
| Invalid: cancelling → failed | `assertTransition('cancelling', 'failed')` | BadRequestException |
| Invalid: completed → anything | `assertTransition('completed', 'running')` | BadRequestException |
| Invalid: failed → anything | `assertTransition('failed', 'running')` | BadRequestException |
| Invalid: cancelled → anything | `assertTransition('cancelled', 'running')` | BadRequestException |
| Invalid: unknown status | `assertTransition('unknown', 'running')` | BadRequestException |

#### 1.2 Event Normalizer (`event-normalizer.spec.ts`)

| Test | Input | Expected |
| ---- | ----- | -------- |
| Strips workspaceId | Envelope with `payload.workspaceId` | `data` has no `workspaceId` |
| Strips checkpointNs | Envelope with `payload.checkpointNs` | `data` has no `checkpointNs` |
| Strips requestedBy | Envelope with `payload.requestedBy` | `data` has no `requestedBy` |
| Redacts tool.started args | `eventType: 'tool.started'` with args | `data.args === '[redacted]'` |
| Passes through message.delta | Delta payload | `data.delta` preserved |
| Returns correct event name | Any envelope | `event === envelope.eventType` |

#### 1.3 Retry Helper (`retry.helper.spec.ts`)

| Test | Expected |
| ---- | -------- |
| Succeeds on first try | Returns result, fn called once |
| Succeeds on retry 2 | fn fails once, succeeds second, returns result |
| Exhausts retries and throws | fn fails 4 times, throws last error |
| Exponential backoff timing | Delays increase: ~100ms, ~400ms, ~1600ms |

#### 1.4 Zod Validation Pipe (`zod-pipe.spec.ts`)

| Test | Expected |
| ---- | -------- |
| Valid body passes through | Returns parsed value |
| Invalid body throws BadRequestException | Exception with Zod error details |
| Missing required field throws | BadRequestException |

#### 1.5 Quota Service — Pure Logic (`quotas.service.spec.ts`)

Mock the DB. Test the decision logic:

| Test | Setup | Expected |
| ---- | ----- | -------- |
| No quota row | DB returns empty | ForbiddenException |
| Insufficient credits | `credit_balance: 5` | 429 |
| Concurrent limit reached | 5 active runs, `max_concurrent: 5` | 429 |
| Run limit reached | `runs_started >= run_limit` | 429 |
| Race condition on deduction | UPDATE returns 0 rows | 429 |
| Happy path | Sufficient everything | No throw, credits deducted |
| Token usage recording | `recordTokenUsage(t, 1500, 500)` | 2 credits deducted, usage updated |
| Approval quota at 80% | 80/100 approvals | `{ allowed: true, warning: '...' }` |
| Approval quota at 100% | 100/100 approvals | `{ allowed: false }` |

---

### 2. Integration Tests

Real NestJS modules with test database. Verify DB queries, Kafka messages, and service interactions.

#### 2.1 Prerequisites

```typescript
// test/setup.ts
// Start Testcontainers for Postgres + Kafka before all tests
// Run Drizzle schema push against test DB
// Provide test module with real DB, mocked Kafka producer
```

#### 2.2 Thread Service Integration (`threads.service.integration.spec.ts`)

| Test | Steps | Verify |
| ---- | ----- | ------ |
| Create thread | `service.create(tenantId, userId, 'My Thread')` | Row in DB, id starts with `thread_`, correct tenant |
| Create thread without title | `service.create(tenantId, userId)` | Row in DB, title is null |
| Find thread by id | Create then find | Returns matching thread |
| Find thread — wrong tenant | Create as tenant A, find as tenant B | NotFoundException |
| Find thread — not found | Random id | NotFoundException |

#### 2.3 Run Service Integration (`runs.service.integration.spec.ts`)

| Test | Steps | Verify |
| ---- | ----- | ------ |
| Create run | `service.create(...)` | Row in DB with status `queued`, Kafka producer called with correct topic + envelope |
| Find run by id | Create then find | Returns matching run |
| Find run — wrong tenant | Create as A, find as B | NotFoundException |
| Find events — empty | New run | Empty array |
| Find events — with afterSequence | Insert events with seq 1-5, query afterSequence=3 | Returns seq 4, 5 |
| Transition: queued → running | `transitionStatus(id, 'queued', 'running')` | Returns 1, DB status is `running` |
| Transition: idempotent skip | Transition same run twice | Second returns 0, no error |
| Transition: invalid | `transitionStatus(id, 'completed', 'running')` | BadRequestException |
| Cancel from queued | `cancel(id, tenant, user)` | Status → `cancelled`, no Kafka event |
| Cancel from running | `cancel(id, tenant, user)` | Status → `cancelling`, Kafka event on `agent.run.admin` |
| Cancel from completed | `cancel(id, tenant, user)` | Returns `{ status: 'completed' }`, no change |

#### 2.4 Approval Service Integration (`approvals.service.integration.spec.ts`)

| Test | Steps | Verify |
| ---- | ----- | ------ |
| Create from event | Call with mock envelope | Row in DB with correct fields |
| Create from event — idempotent | Call twice with same approvalId | Only one row, no error |
| Resolve approval | Create then resolve as approved | Status `approved`, Kafka event published |
| Resolve — already resolved | Resolve twice | Second call returns early, no error |
| Resolve — wrong tenant | Create as A, resolve as B | NotFoundException |
| Find by run id | Create 2 approvals for run | Returns both |

#### 2.5 Quota Integration (`quotas.service.integration.spec.ts`)

| Test | Steps | Verify |
| ---- | ----- | ------ |
| Full happy path | Insert quota row, call checkAndDeduct | Credits decremented by 10, usage row created |
| Concurrent run check | Create 5 runs in non-terminal states, call checkAndDeduct | 429 |
| Token usage updates usage table | Call recordTokenUsage | tenant_usage row updated |
| Period rollover | Usage in 2026-03, new run in 2026-04 | New usage row for 2026-04 |

---

### 3. Kafka Consumer Tests

Test that consumers correctly parse, validate, route, and deadletter events.

#### 3.1 Run Events Consumer (`run-events.consumer.spec.ts`)

| Test | Input | Expected |
| ---- | ----- | -------- |
| Valid event | Well-formed envelope | EventEmitter2 emits `run.event.${eventType}` |
| Invalid JSON | `"not json"` | Published to deadletter |
| Invalid envelope | Missing required fields | Published to deadletter |
| Processing failure + retry | Handler throws 3 times | 3 retries, then deadletter |
| Offset resolved | Any message | `resolveOffset` called |

#### 3.2 Run Results Consumer (`run-results.consumer.spec.ts`)

Same pattern as above, emitting `run.result.${eventType}`.

#### 3.3 Approvals Consumer (`approvals.consumer.spec.ts`)

| Test | Input | Expected |
| ---- | ----- | -------- |
| approval.required event | Valid envelope | Emits `run.approval.required` |
| approval.resolved event | Valid envelope | Skipped (not processed by Node) |
| Invalid envelope | Bad schema | Deadlettered |

---

### 4. SSE Streaming Tests

#### 4.1 Stream Service Unit (`stream.service.spec.ts`)

| Test | Steps | Expected |
| ---- | ----- | -------- |
| Add connection | Call addConnection | Connection in map |
| Send event to correct tenant | Add conn for tenant A, emit event for tenant A | `res.write` called |
| Tenant isolation | Add conn for tenant A, emit event for tenant B | `res.write` NOT called |
| Terminal event closes connection | Emit `run.completed` | `res.end` called |
| Heartbeat | Wait 15s (or mock timer) | `:heartbeat\n\n` written |
| Cleanup on disconnect | Trigger `res.close` event | Connection removed from map |
| Shutdown drain | Call `onModuleDestroy` | All connections get `event: shutdown`, then `res.end` |

#### 4.2 Stream Controller Integration (`stream.controller.spec.ts`)

| Test | Steps | Expected |
| ---- | ----- | -------- |
| SSE headers set | `GET /v1/runs/:id/stream` | `Content-Type: text/event-stream`, `Cache-Control: no-cache` |
| Reconnection catchup | Set `Last-Event-ID: 5`, have events 1-10 in DB | Events 6-10 written first |
| Terminal run returns immediately | Run status `completed` | Sends final event, closes |
| Wrong tenant | Run belongs to tenant A, request from B | NotFoundException |

---

### 5. Event Listener Tests

#### 5.1 Result Events Listener (`result-events.listener.spec.ts`)

| Test | Input | Expected |
| ---- | ----- | -------- |
| run.started | Envelope | `transitionStatus(runId, 'queued', 'running')` called |
| run.completed (normal) | Run status `running` | Transition to `completed` |
| run.completed (cancelling) | Run status `cancelling` | **Dropped** — no transition |
| run.failed (normal) | Run status `running` | Transition to `failed` |
| run.failed (cancelling) | Run status `cancelling` | **Dropped** — no transition |
| run.cancelled | Run status `cancelling` | Transition to `cancelled` |

#### 5.2 Approval Events Listener (`approval-events.listener.spec.ts`)

| Test | Input | Expected |
| ---- | ----- | -------- |
| approval.required | Envelope | Approval row created, run → `waiting_approval` |
| Duplicate approval.required | Same envelope twice | Idempotent — one row |

---

### 6. API Endpoint Tests (E2E)

Full HTTP tests with Supertest against a running NestJS app with test DB.

#### 6.1 Auth

| Test | Request | Expected |
| ---- | ------- | -------- |
| No token | `GET /v1/threads/x` | 401 |
| Invalid token | `Authorization: Bearer garbage` | 401 |
| Expired token | Valid but expired JWT | 401 |
| Missing tenantId claim | JWT without tenantId | 401 |
| Valid token | Correct RS256 JWT | 200/201/202 |

#### 6.2 Threads

| Test | Request | Expected |
| ---- | ------- | -------- |
| Create thread | `POST /v1/threads { title: "Test" }` | 201, body has `id`, `status: 'active'` |
| Get thread | `GET /v1/threads/:id` | 200, correct thread |
| Get thread — not found | `GET /v1/threads/nonexistent` | 404 |
| Get thread — wrong tenant | Thread from tenant A, request from B | 404 |

#### 6.3 Runs

| Test | Request | Expected |
| ---- | ------- | -------- |
| Create run | `POST /v1/threads/:id/messages { message, agentProfile }` | 202, `{ runId, threadId, status: 'queued' }` |
| Invalid agentProfile | `agentProfile: 'invalid'` | 400 |
| Missing message | `{}` | 400 |
| Get run | `GET /v1/runs/:id` | 200 |
| Get events | `GET /v1/runs/:id/events` | 200, array |
| Cancel run | `POST /v1/runs/:id/cancel` | 200, `{ status: 'cancelled' }` or `{ status: 'cancelling' }` |

#### 6.4 Approvals

| Test | Request | Expected |
| ---- | ------- | -------- |
| Resolve approval | `POST /v1/approvals/:id/resolve { decision: 'approved' }` | 200 |
| Invalid decision | `{ decision: 'maybe' }` | 400 |
| Already resolved | Resolve twice | 400 or idempotent 200 |
| Wrong tenant | Approval from tenant A, resolve from B | 404 |

#### 6.5 Health & Metrics

| Test | Request | Expected |
| ---- | ------- | -------- |
| Health check | `GET /v1/health` | 200, no auth required |
| Ready check | `GET /v1/ready` | 200, no auth required |
| Metrics | `GET /v1/metrics` | 200, Prometheus format, no auth required |

#### 6.6 Rate Limiting

| Test | Request | Expected |
| ---- | ------- | -------- |
| Under limit | 60 requests in 60s | All 200 |
| Over limit | 61st request in 60s | 429 |

---

### 7. Quota E2E Tests

| Test | Setup | Request | Expected |
| ---- | ----- | ------- | -------- |
| Quota exceeded | Set `credit_balance: 5` | Create run | 429 `Credit quota exceeded` |
| Concurrent limit | 5 active runs | Create run | 429 `Concurrent run limit reached` |
| Happy path deduction | `credit_balance: 100` | Create run | 202, balance now 90 |

---

## Debugging Playbook

### Common Issues & How to Diagnose

#### 1. Run stuck in `queued`

**Symptoms:** Run created but never transitions to `running`.

**Debug steps:**
```bash
# Check if event was published to Kafka
kafka-console-consumer --topic agent.run.requested --from-beginning --max-messages 5

# Check worker consumer group lag
kafka-consumer-groups --describe --group agent-worker

# Check run record in DB
psql -c "SELECT id, status, created_at FROM runs WHERE id = 'run_xxx'"
```

**Likely causes:**
- Worker not consuming from `agent.run.requested`
- Worker consumer group not subscribed
- Kafka connectivity issue

#### 2. Run stuck in `running` (no events arriving)

**Debug steps:**
```bash
# Check if worker is emitting events
kafka-console-consumer --topic agent.run.events --from-beginning

# Check Node consumer group lag
kafka-consumer-groups --describe --group node-control-plane-events

# Check Node logs for consumer errors
grep "Consumer.*error" logs/app.log
```

**Likely causes:**
- Node consumer not connected
- AJV validation rejecting events (check deadletter topic)
- EventEmitter2 listener not registered

#### 3. SSE not receiving events

**Debug steps:**
```bash
# Test SSE connection directly
curl -N -H "Authorization: Bearer $TOKEN" http://localhost:3000/v1/runs/$RUN_ID/stream

# Check active SSE connections metric
curl http://localhost:3000/v1/metrics | grep sse_active

# Check if events are being emitted internally
# Add temporary log in StreamService.handleRunEvent
```

**Likely causes:**
- Client connected to wrong Node instance (sticky session issue)
- Run already in terminal state (SSE closes immediately)
- Tenant mismatch between event and connection

#### 4. Approval not resuming the run

**Debug steps:**
```bash
# Check approval record
psql -c "SELECT * FROM approvals WHERE id = 'appr_xxx'"

# Check if approval.resolved was published
kafka-console-consumer --topic agent.run.approvals --from-beginning

# Check worker approval consumer
kafka-consumer-groups --describe --group agent-worker
```

**Likely causes:**
- Approval already resolved (idempotent skip)
- Worker not consuming from `agent.run.approvals`
- Wrong threadId as Kafka key (partition mismatch)

#### 5. Cancellation not working

**Debug steps:**
```bash
# Check run status
psql -c "SELECT id, status FROM runs WHERE id = 'run_xxx'"

# Check if cancel event was published
kafka-console-consumer --topic agent.run.admin --from-beginning

# Check if worker emitted run.cancelled
kafka-console-consumer --topic agent.run.results --from-beginning
```

**Likely causes:**
- Run already in terminal state
- Worker not consuming `agent.run.admin`
- Worker completed before seeing cancel (but cancelling wins, so Node drops the completion)

#### 6. Duplicate events / idempotency failures

**Debug steps:**
```bash
# Check for duplicate run_events
psql -c "SELECT run_id, sequence, COUNT(*) FROM run_events GROUP BY run_id, sequence HAVING COUNT(*) > 1"

# Check Kafka consumer lag and rebalancing
kafka-consumer-groups --describe --group node-control-plane-results

# Check deadletter for rejected duplicates
kafka-console-consumer --topic agent.deadletter --from-beginning
```

**Likely causes:**
- Kafka rebalance causing re-delivery
- Missing idempotency guard on consumer

#### 7. Quota incorrectly blocking

**Debug steps:**
```bash
# Check quota state
psql -c "SELECT * FROM quotas WHERE tenant_id = 'tenant_xxx'"

# Check usage
psql -c "SELECT * FROM tenant_usage WHERE tenant_id = 'tenant_xxx'"

# Check concurrent run count
psql -c "SELECT COUNT(*) FROM runs WHERE tenant_id = 'tenant_xxx' AND status IN ('queued','running','waiting_approval')"
```

**Likely causes:**
- Stale runs stuck in non-terminal state (need cleanup job)
- Credit balance went negative from token usage
- Wrong period in tenant_usage

---

## Observability Checklist

### Logs to Monitor

| Log Pattern | Meaning |
| ----------- | ------- |
| `POST /v1/threads/:id/messages 202` | Run created successfully |
| `POST /v1/threads/:id/messages 429` | Quota blocked |
| `Consumer [events] batch error` | Kafka consumer failure |
| `Retries exhausted` | Event sent to deadletter |
| `Invalid envelope` | AJV validation failure |
| `Auth failed:` | JWT verification failure |
| `Invalid transition:` | State machine violation |
| `Draining * SSE run channels` | Graceful shutdown in progress |

### Metrics to Alert On

| Metric | Condition | Severity |
| ------ | --------- | -------- |
| `kafka_consumer_lag` | > 1000 for 5 min | Warning |
| `kafka_consumer_lag` | > 10000 for 5 min | Critical |
| `sse_active_connections` | > 10000 | Warning |
| `http_request_duration_seconds{quantile="0.99"}` | > 5s | Warning |
| `run_state_transitions_total{to="failed"}` | Spike > 10/min | Warning |
| Deadletter topic message count | > 0 | Warning |
| Health endpoint | Non-200 | Critical |

### Key Kafka Consumer Groups to Monitor

| Group | Topics | What to Watch |
| ----- | ------ | ------------- |
| `node-control-plane-events` | `agent.run.events` | Lag = delayed SSE delivery |
| `node-control-plane-results` | `agent.run.results` | Lag = delayed run completion |
| `node-control-plane-approvals` | `agent.run.approvals` | Lag = delayed approval surfacing |
| `agent-worker` | `agent.run.requested` | Lag = runs stuck in queued |

---

## Test Execution Order

### Local Development

```bash
# 1. Unit tests (fast, no deps)
npm run test -- --testPathPattern='unit'

# 2. Integration tests (needs test DB + Kafka via Testcontainers)
npm run test -- --testPathPattern='integration'

# 3. E2E tests (full app)
npm run test:e2e
```

### CI Pipeline

```
┌─────────────┐     ┌──────────────────┐     ┌───────────┐
│ Unit Tests   │ ──► │ Integration Tests │ ──► │ E2E Tests │
│ (~5s)        │     │ (~30s)            │     │ (~60s)    │
└─────────────┘     └──────────────────┘     └───────────┘
```

Fail fast: unit tests run first. If they fail, skip the rest.

---

## Test File Structure

```
test/
├── unit/
│   ├── run-state-machine.spec.ts
│   ├── event-normalizer.spec.ts
│   ├── retry-helper.spec.ts
│   └── zod-pipe.spec.ts
├── integration/
│   ├── setup.ts                    # Testcontainers bootstrap
│   ├── threads.service.spec.ts
│   ├── runs.service.spec.ts
│   ├── approvals.service.spec.ts
│   ├── quotas.service.spec.ts
│   ├── run-events.consumer.spec.ts
│   ├── run-results.consumer.spec.ts
│   ├── approvals.consumer.spec.ts
│   ├── stream.service.spec.ts
│   ├── result-events.listener.spec.ts
│   └── approval-events.listener.spec.ts
├── e2e/
│   ├── setup.ts
│   ├── auth.e2e-spec.ts
│   ├── threads.e2e-spec.ts
│   ├── runs.e2e-spec.ts
│   ├── approvals.e2e-spec.ts
│   ├── stream.e2e-spec.ts
│   ├── quotas.e2e-spec.ts
│   └── health.e2e-spec.ts
└── helpers/
    ├── jwt.helper.ts               # Generate test JWTs
    ├── db.helper.ts                 # Seed/cleanup test data
    └── kafka.helper.ts             # Mock Kafka producer/consumer
```

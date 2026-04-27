# Agent Panel — Node Control Plane

The user-facing orchestration layer between browser/SDK/Slack clients and a Python agent worker. Handles authentication, run lifecycle, real-time streaming, approval workflows, quota enforcement, and Slack integration. The Python worker stays agnostic to delivery channels — all client logic lives here.

## Architecture

```
Browser/SDK ──► REST API + SSE
Slack       ──► /slack/commands, /slack/events
                    │
                    ▼
            ┌──────────────────┐
            │  Node Control    │
            │  Plane (NestJS)  │
            └──────┬───────────┘
                   │
          ┌────────┼────────┐
          ▼        ▼        ▼
       Postgres   Kafka   MinIO/S3
          ▲        │
          │        ▼
       Python Agent Worker
```

## Tech Stack

| Component | Choice |
|-----------|--------|
| Framework | NestJS + TypeScript |
| ORM | Drizzle ORM |
| Database | PostgreSQL (shared with worker) |
| Message bus | KafkaJS |
| Validation | Zod (API) + AJV (Kafka) |
| Auth | RS256 JWT |
| Real-time | SSE (Server-Sent Events) |
| Slack | @slack/web-api + OAuth v2 with token rotation |
| Artifacts | @aws-sdk/client-s3 (MinIO) |
| Metrics | prom-client (Prometheus) |

## Project Structure

```
src/
├── main.ts                        # Bootstrap, CORS, raw body, shutdown hooks
├── app.module.ts                  # Root module (13 modules)
│
├── auth/                          # JWT guard, roles, tenant RLS, login/refresh
├── db/                            # Drizzle schema (12 tables), pg pool
├── kafka/                         # Producer, consumers, AJV, topic routing
├── channels/                      # Dynamic channel config CRUD (Slack, Discord, Teams, webhook)
├── threads/                       # CRUD, messages history, per-channel mapping
├── runs/                          # CRUD, state machine, cancel, reflection spawning
├── stream/                        # SSE endpoint, connection manager, event normalizer
├── approvals/                     # HITL workflow, scheduler (expiry cron), resolve
├── quotas/                        # Credit wallet, concurrent limits, usage tracking
├── slack/                         # Commands, events, OAuth, signature guard, DM/channel reply
├── memory/                        # Thread summaries, long-term memories CRUD
├── health/                        # /health, /ready (Terminus)
├── metrics/                       # /metrics (Prometheus)
└── shared/                        # Event types, envelope, Zod pipe, exception filter, logging
```

## Setup

### Prerequisites

- Node.js 20+
- PostgreSQL (shared with agent-worker, already running via Docker)
- Kafka (already running via Docker)
- MinIO (for artifact storage, already running via Docker)

### Install

```bash
npm install
```

### Configure

```bash
cp .env.example .env
```

Key environment variables:

```env
DATABASE_URL=postgresql://node_role:node_secret@localhost:5432/agent_worker
KAFKA_BOOTSTRAP_SERVERS=localhost:9094
KAFKA_CONSUMER_GROUP=node-control-plane
JWT_PUBLIC_KEY_PATH=./keys/public.pem
JWT_PRIVATE_KEY_PATH=./keys/private.pem
PORT=5000
```

Generate JWT keys (first time only):

```bash
mkdir -p keys
openssl genpkey -algorithm RSA -out keys/private.pem -pkeyopt rsa_keygen_bits:2048
openssl rsa -pubout -in keys/private.pem -out keys/public.pem
```

### Run

```bash
# Development (watch mode)
npm run start:dev

# Production
npm run build
npm run start:prod
```

### Test

```bash
# Unit tests
npm run test -- --testPathPattern='unit'

# Integration tests
npm run test -- --testPathPattern='integration'

# E2E tests
npm run test:e2e
```

## API Overview

Base URL: `http://localhost:5000/v1/agent-panel`

### Auth (no token required)

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/auth/login` | Get access + refresh tokens |
| POST | `/auth/refresh` | Refresh access token |

### Threads

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/threads` | List user's threads |
| POST | `/threads` | Create thread |
| GET | `/threads/:id` | Get thread |
| GET | `/threads/:id/messages` | Get conversation history |
| PATCH | `/threads/:id` | Rename thread |
| DELETE | `/threads/:id` | Archive thread |

### Runs

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/threads/:id/messages` | Send message (create run) → 202 |
| GET | `/runs/:id` | Get run status |
| GET | `/runs/:id/events` | Get historical events |
| GET | `/runs/:id/stream` | SSE real-time stream |
| GET | `/runs/:id/artifact` | Download generated document |
| POST | `/runs/:id/cancel` | Cancel run |

### Approvals

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/approvals` | List pending approvals |
| GET | `/approvals/:id` | Get approval details |
| POST | `/approvals/:id/resolve` | Approve or reject |

### Memory

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/memory/threads/:id/summaries` | Thread summaries |
| GET | `/memory/long-term` | Long-term memories |
| DELETE | `/memory/long-term/:id` | Delete memory |

### Health & Metrics (no token required)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/health` | Health check |
| GET | `/ready` | Readiness check |
| GET | `/metrics` | Prometheus metrics |

### Slack (signature-verified, no JWT)

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/slack/commands` | Slash command handler |
| POST | `/slack/events` | Events API (mentions, DMs) |
| GET | `/slack/oauth/callback` | OAuth install flow |

### Channels (admin)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/channels` | List channel configs |
| GET | `/channels/:id` | Get channel config |
| POST | `/channels` | Create channel config |
| PATCH | `/channels/:id` | Update channel config |
| DELETE | `/channels/:id` | Delete channel config |

## Kafka Topics

Topics follow the convention `agent.{worker}.{type}`, routed by `agentProfile`:

| Profile | Worker | Topic Prefix |
|---------|--------|-------------|
| `research-agent`, `code-agent` | agent-worker | `agent.run.*` |
| `swarm` | agent-swarm | `agent.swarm.*` |

Each worker has 4 topics:

| Suffix | Node Role | Purpose |
|--------|-----------|---------|
| `.requested` | Producer | Trigger runs |
| `.events` | Consumer | Progress streaming |
| `.results` | Consumer | Final outcomes |
| `.approvals` | Both | Approval requests & responses |

Plus shared topics:

| Topic | Node Role | Purpose |
|-------|-----------|---------|
| `agent.run.admin` | Producer | Cancel commands |
| `agent.deadletter` | Producer | Failed messages |

Adding a new worker requires one line in `src/kafka/topic-routing.ts` — consumers auto-subscribe to all worker topics.

## Database Tables

9 tables shared with the Python worker:

| Table | Node Access | Purpose |
|-------|-------------|---------|
| `threads` | Read/Write | Conversations |
| `runs` | Read/Write | Run lifecycle |
| `run_events` | Read only | Event replay |
| `approvals` | Read/Write | HITL approvals |
| `artifacts` | Read only | Generated files |
| `quotas` | Read/Write | Credit limits |
| `tenant_usage` | Read/Write | Usage tracking |
| `thread_summaries` | Read only | Conversation summaries |
| `long_term_memories` | Read/Delete | Persistent memories |

Plus 2 Slack-specific tables: `slack_installations`, `slack_users`.
Plus 1 channel config table: `channel_configs` (multi-channel credentials store).

## Run State Machine

```
queued → running → waiting_approval → running (resumed)
  │          │            │
  │          │            ├→ cancelling → cancelled
  │          ├→ cancelling → cancelled
  │          ├→ completed
  │          └→ failed
  └→ cancelled
```

Cancelling always wins — once set, only `cancelled` is valid.

## Key Design Decisions

1. **SSE over WebSocket** — simpler, sufficient for unidirectional streaming
2. **Kafka partitioned by thread_id** — preserves ordering, prevents checkpoint corruption
3. **Cooperative cancellation** — Node sets `cancelling`, worker stops gracefully
4. **Node never writes run_events** — worker owns the execution audit log
5. **Fail-fast quotas** — checked before Kafka publish
6. **Event normalization** — raw Kafka events never exposed to clients
7. **Slack-agnostic worker** — all Slack logic in Node
8. **Reflection runs** — auto-spawned after task completion for memory extraction

## Documentation

See `docs/` for detailed specs:

- `01-implementation-plan.md` — Original 10-phase build plan
- `02-testing-plan.md` — Test strategy and debugging playbook
- `03-ui-integration-guide.md` — SSE client examples
- `04-slack-integration-spec.md` — Slack connector design
- `07-execution-plan.md` — End-to-end startup guide
- `08-hitl-panel-plan.md` — Approval workflow v2
- `11-memory-panel-plan.md` — Memory & reflection system
- `12-ui-api-reference.md` — Complete API reference for UI developers

## License

Private — internal use only.

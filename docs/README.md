# Documentation Index — Agent Panel (NestJS Control Plane)

## Project Foundation

| # | Document | Description |
|---|---|---|
| 01 | [Implementation Plan](01-implementation-plan.md) | Architecture, modules, DB ownership, Kafka topics, API endpoints |
| 02 | [Testing Plan](02-testing-plan.md) | Unit, integration, e2e test strategy |
| 03 | [UI Integration Guide](03-ui-integration-guide.md) | REST API reference for frontend consumers |

## Slack Integration

| # | Document | Description |
|---|---|---|
| 04 | [Slack Integration Spec](04-slack-integration-spec.md) | Full Slack connector specification — OAuth, events, message handling |
| 05 | [Slack Implementation Plan](05-slack-implementation-plan.md) | Step-by-step implementation plan for the Slack module |
| 06 | [Slack Chat Events Spec](06-slack-chat-events-spec.md) | `/slack/events` endpoint — event types, validation, response format |

## Execution

| # | Document | Description |
|---|---|---|
| 07 | [Execution Plan](07-execution-plan.md) | Infrastructure, config, Slack app setup, end-to-end flow, artifact delivery, thread mapping |

## Cross-Service Features

| # | Document | Description |
|---|---|---|
| 08 | [HITL — Panel Plan](08-hitl-panel-plan.md) | Panel-side approval changes: consumer filter, richer persistence, expiry scheduler, cancellation cascade. Counterpart: `agent-worker/docs/14-hitl-worker-plan.md` |

## Features

| # | Document | Description |
|---|---|---|
| 11 | [Memory & Reflection — Panel Plan](11-memory-panel-plan.md) | Spawn reflection runs, memory CRUD endpoints, Drizzle schema. Counterpart: `agent-worker/docs/23-memory-worker-plan.md` |
| 12 | [UI API Reference](12-ui-api-reference.md) | Full API reference for UI developers + typical UI flow |
| 13 | [UI Panel Changes](13-ui-panel-changes.md) | 4 changes needed: list threads, artifact download, approval inbox, CORS |
| 14 | [Fix — Artifact Download 404](14-fix-artifact-download-404.md) | `getArtifact` reads wrong nesting level — `payload.artifact_uri` should be `payload.payload.artifact_uri` |
| 15 | [Fix — PDF Shows Text and File](15-fix-pdf-shows-text-and-file.md) | When artifact exists, send short message + file instead of full synthesis + file |
| 16 | [Conversation History Endpoint](16-conversation-history-endpoint.md) | `GET /threads/:threadId/messages` — returns user/assistant pairs for chat UI rendering |

## Architecture

| # | Document | Description |
|---|---|---|
| 17 | [Architecture Diagrams](17-architecture-diagrams.md) | Mermaid diagrams: system overview, LangGraph flow, harness concerns, Kafka sequence, data model |

## Infrastructure

| # | Document | Description |
|---|---|---|
| 18 | [Topic Routing](18-topic-routing.md) | Convention-based Kafka topic routing — `agent.{worker}.requested/events/results/approvals`. One-line change to add new workers. |
| 19 | [Dynamic Channel Config](19-dynamic-channel-config.md) | Move Slack credentials from `.env` to DB. Multi-app Slack, future channels (Discord, Teams, webhook), per-tenant config. |
| 20 | [UI Multi-Worker Integration](20-ui-multi-worker-integration.md) | How the UI switches between agent-worker and agent-swarm. Agent selector, SSE events per worker, swarm progress UI. |
| 21 | [Fix — Code Artifacts](21-fix-code-artifacts.md) | Handle `artifact_uris` (plural) from code-generated charts/files in Slack + new list artifacts API endpoint. |
| 22 | [Checkpoint + Preferences Connector-Safe Implementation](22-checkpoint-preferences-connector-safe-implementation.md) | Panel implementation plan for swarm docs 16/17: checkpoint targeting, redo flow, user preferences read path, lineage metadata, metrics, and connector-boundary guardrails. |
| 23 | [Checkpoint + Preferences Shared Migration SQL](23-checkpoint-preferences-shared-migration.sql) | Additive shared DB migration for `runs` lineage fields and new `user_preferences` table (to run in shared worker migration pipeline). |
| 24 | [Checkpoint + Preferences Smoke Test](24-checkpoint-preferences-smoke-test.md) | Curl-based post-migration verification for checkpoint-targeted runs, redo endpoint, checkpoint introspection, preferences admin read, and metrics counters. |
| 25 | [Go-Live Readiness Report — Checkpoint + Redo + Preferences](25-go-live-readiness-checkpoint-preferences.md) | Staff-level readiness review: build/test evidence, endpoint/migration/metrics verification, decision status, and release blockers. |
| 26 | [Fix Plan — Readiness Gaps (Metrics + Smoke Test Runbook)](26-fix-readiness-gaps-metrics-and-smoke-doc.md) | Coding-agent implementation checklist to close readiness blockers: wire `preferences_loaded_per_run` increments and align smoke-test base URL. |
| 27 | [Go-Live Readiness Follow-up #2](27-go-live-readiness-followup-2.md) | Re-verification after fix request: blockers still open (`preferences_loaded_per_run` not incremented, smoke test base URL mismatch), final status remains No-Go. |

## Bug Fixes

| # | Document | Description |
|---|---|---|
| 09 | [Fix — Invalid thread_ts](09-fix-invalid-thread-ts.md) | Slack replies fail with `invalid_thread_ts` for non-threaded mentions — placeholder strings stored instead of null |

## Runbooks

| # | Document | Description |
|---|---|---|
| 10 | [Slack Fix & Verification Runbook](10-slack-fix-and-verification-runbook.md) | Ordered 6-step guide to get Slack working end-to-end across both repos |

## Reading Order

**New to the project →** 01 → 03 → 02

**Slack integration →** 04 → 05 → 06

**Running the system →** 07 (covers both agent-panel and agent-worker startup)

## Related

- **agent-worker** (`/Users/ai/Documents/agent-worker/docs/`) — Python execution plane docs (harness, graph, tools, optimizations)

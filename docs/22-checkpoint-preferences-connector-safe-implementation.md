# Implementation Plan — Preferences + Checkpoint/Redo (Connector-Safe)

**Date:** 2026-05-05
**Severity:** 🟠 Medium — feature parity gap vs `agent-swarm` changes 16/17
**Repo:** `agent-panel`
**Depends on:** `agent-swarm/docs/16-user-preferences-background-pipeline.md`, `agent-swarm/docs/17-checkpoint-targeting-and-redo-flow.md`

---

## Goal

Implement the panel-side changes needed for:

1. Durable user preferences pipeline integration (change 16).
2. Explicit checkpoint targeting and redo-from-checkpoint flow (change 17).

while preserving `agent-panel`'s architecture as a control-plane connector between clients and workers.

---

## Design Boundary (Must Hold)

`agent-panel` is responsible for:

- API contracts and request validation.
- run/request metadata persistence and lineage.
- orchestration endpoints and event publishing.
- observability/admin read surfaces.

`agent-panel` must not own:

- LLM-based preference extraction logic.
- checkpoint state reconstruction logic.
- worker execution semantics beyond validation and routing.

---

## Current Gap Summary

Missing in current panel code:

- No `user_preferences` table or preference admin endpoint.
- No `checkpoint_id` in run request schemas/events.
- No run lineage fields (`checkpoint_id`, `redo_of_run_id`, `redo_source_checkpoint_id`, `branch_mode`) in `runs`.
- No `POST /admin/runs/:runId/redo`.
- No `GET /admin/runs/:runId/checkpoints`.
- No preference/checkpoint metrics.

---

## Implementation (Phased)

### Phase 1 — Contract plumbing for checkpoint targeting

**Files**
- `src/threads/threads.controller.ts`
- `src/runs/runs.service.ts`
- `src/shared/events/event-types.ts`

**Changes**
- Extend create-run request schema with optional `checkpointId` and `checkpointNs` override (if allowed).
- Map `checkpointId` -> internal `checkpoint_id` pass-through to run creation.
- Extend `RunRequestedPayload` with optional `checkpointId`/`checkpoint_id` support.
- Include checkpoint target in published `run.requested` event payload.

**Exit criteria**
- Existing clients without checkpoint fields still work.
- New clients can target a specific checkpoint through the same run-creation path.

---

### Phase 2 — Run lineage metadata persistence

**Files**
- `src/db/schema.ts`
- DB migration files (shared migration path)
- `src/runs/runs.service.ts`

**Changes**
- Add nullable run columns:
  - `checkpoint_id`
  - `redo_of_run_id`
  - `redo_source_checkpoint_id`
  - `branch_mode`
- Persist lineage fields on run creation when provided.
- Ensure `findById` / run DTO responses expose lineage metadata.

**Exit criteria**
- Regular runs remain unaffected (null lineage).
- Targeted/redo runs persist lineage consistently.

---

### Phase 3 — Redo-from-checkpoint orchestration endpoint

**Files**
- `src/runs/runs.controller.ts`
- `src/runs/runs.service.ts`
- `src/auth/roles.guard.ts` (if admin guard wiring needed)

**Changes**
- Add admin endpoint: `POST /admin/runs/:runId/redo`.
- Request body:
  - `source_checkpoint_id` (required)
  - `instruction` (optional)
  - `branch_mode` (default `branch`)
  - optional overrides (`agent_profile`, `workspace_id`)
- Service behavior:
  1. Resolve source run.
  2. Create new run with:
     - `checkpoint_id=source_checkpoint_id`
     - `redo_of_run_id=source run id`
     - `redo_source_checkpoint_id=source_checkpoint_id`
     - branch namespace for `branch_mode=branch` (e.g. `redo:<runId>:<ts>`).
  3. Publish standard `run.requested` envelope for worker consumption.

**Exit criteria**
- Redo creates a new run id and preserves original run timeline.
- Response returns linkage metadata for UI.

---

### Phase 4 — Checkpoint introspection endpoint

**Files**
- `src/runs/runs.controller.ts`
- `src/runs/runs.service.ts`

**Changes**
- Add admin endpoint: `GET /admin/runs/:runId/checkpoints`.
- Return checkpoint list with:
  - `checkpoint_id`
  - `parent_checkpoint_id` (if available)
  - ordering/timestamp metadata
  - optional step/node metadata
  - optional state-change summary (if exposed by worker/checkpointer API)

**Notes**
- Panel may proxy/compose from worker-exposed introspection source.
- Do not re-implement checkpointer internals in panel.

**Exit criteria**
- UI can present selectable checkpoints for redo initiation.

---

### Phase 5 — User preferences read path + admin surface

**Files**
- `src/db/schema.ts`
- DB migration files
- `src/memory/memory.service.ts`
- `src/memory/memory.controller.ts` (or new admin controller)

**Changes**
- Add `user_preferences` table model:
  - `tenant_id`, `user_id`, `key`, `value`, `confidence`, `status`, `source_run_id`, `source_thread_id`, `last_seen_at`, timestamps.
- Add read API:
  - `GET /admin/users/:userId/preferences`
- Optional controls (if needed later):
  - recompute
  - override

**Notes**
- Extraction writer may be worker-owned; panel must remain read/inspect + trigger only.

**Exit criteria**
- Operators can inspect active preferences per user.

---

### Phase 6 — Validation, deterministic errors, and metrics

**Files**
- `src/runs/runs.service.ts`
- `src/metrics/metrics.service.ts`

**Changes**
- Add checkpoint scope validation guard (tenant/thread/ns ownership).
- Normalize failures to deterministic codes:
  - `CHECKPOINT_NOT_FOUND`
  - `CHECKPOINT_SCOPE_MISMATCH`
  - `CHECKPOINT_FORBIDDEN`
- Add counters:
  - `run_started_from_checkpoint_total`
  - `run_redo_total`
  - `run_redo_branch_total`
  - `checkpoint_validation_failed_total`
  - `preferences_loaded_per_run`
  - `preferences_extracted_total` / `preferences_upserted_total` / `preferences_conflict_total` (if panel receives extraction events)

**Exit criteria**
- Invalid checkpoint requests fail early and predictably.
- New feature behavior is observable in Prometheus.

---

## API Additions

### Run creation payload extension

`POST /threads/:threadId/messages`

```json
{
  "message": "redo this with stricter risk constraints",
  "agentProfile": "swarm",
  "checkpointId": "chk_abc123",
  "metadata": {}
}
```

### New admin endpoints

- `POST /admin/runs/:runId/redo`
- `GET /admin/runs/:runId/checkpoints`
- `GET /admin/users/:userId/preferences`

---

## Verification Plan

1. **Backward compatibility**
   - Existing run creation (no `checkpointId`) behaves unchanged.
2. **Checkpoint targeting**
   - Start run with explicit checkpoint; verify event payload includes checkpoint target.
3. **Redo**
   - Redo from checkpoint creates new run with lineage fields populated.
4. **Validation**
   - Invalid/mismatched checkpoint returns deterministic code.
5. **Preferences admin**
   - Preference read endpoint returns active preferences for user.
6. **Metrics**
   - New counters increment on targeted start/redo/validation failures.

---

## Rollout Strategy

1. Ship schema + read-only endpoints first.
2. Ship checkpoint targeting pass-through behind feature flag.
3. Enable redo endpoint for admin only.
4. Enable preference extraction trigger integration (non-blocking).
5. Broaden rollout after metric and error-rate review.

---

## Out of Scope (This Repo)

- Preference extraction prompt engineering and conflict intelligence.
- Checkpointer internals and checkpoint state computation.
- Worker graph execution behavior changes.

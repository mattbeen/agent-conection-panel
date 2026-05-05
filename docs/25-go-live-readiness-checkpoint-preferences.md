# Go-Live Readiness Report — Checkpoint + Redo + Preferences

**Date:** 2026-05-05  
**Scope:** `agent-panel` readiness for swarm changes 16/17  
**Method:** code inspection + local build/test + migration-path verification

---

## Executive Verdict

**Status:** 🟡 Conditionally ready (not fully green)

- Core contract wiring and new endpoints are implemented.
- Build/test baseline is healthy.
- One required metric assertion path is incomplete (`preferences_loaded_per_run` increment not wired).
- Smoke test runbook has a base URL inconsistency with repo defaults.

---

## Verification Evidence

### 1) Build and tests

Executed in `/Users/ai/Documents/agent-panel`:

- `npm run build` ✅ passed
- `npm run test -- --runInBand` ✅ passed  
  - Test suites: 7/7
  - Tests: 39/39

### 2) Endpoint smoke checklist (code-level verification)

Confirmed route definitions:

- `POST /admin/runs/:runId/redo` ✅ (`src/runs/admin-runs.controller.ts`)
- `GET /admin/runs/:runId/checkpoints` ✅ (`src/runs/admin-runs.controller.ts`)
- `GET /admin/users/:userId/preferences` ✅ (`src/memory/admin-users.controller.ts`)
- `POST /threads/:threadId/messages` accepts `checkpointId`/`checkpointNs` ✅ (`src/threads/threads.controller.ts`)

### 3) Migration verification

Confirmed shared SQL migration exists:

- `docs/23-checkpoint-preferences-shared-migration.sql` ✅
  - Adds run lineage columns.
  - Adds `user_preferences` table and indexes.

Confirmed no local migration runner scripts/config in this repo:

- No `drizzle.config.*` in repo root.
- No migration npm scripts in `package.json`.

Interpretation:
- This matches stated intent: migration must run in shared worker DB pipeline.
- Production readiness depends on execution in that upstream migration path.

### 4) Metric assertions (definition + increment wiring)

Metrics defined in `src/metrics/metrics.service.ts`:

- `run_started_from_checkpoint_total` ✅
- `run_redo_total` ✅
- `run_redo_branch_total` ✅
- `checkpoint_validation_failed_total` ✅
- `preferences_loaded_per_run` ✅

Increment wiring found:

- `runStartedFromCheckpoint.inc()` ✅
- `runRedoTotal.inc()` ✅
- `runRedoBranchTotal.inc()` ✅
- `checkpointValidationFailed.inc()` ✅
- `preferencesLoadedPerRun.inc()` ❌ not found

---

## Readiness Decision by Area

- **Contract/API readiness:** ✅ Ready
- **Run lineage persistence:** ✅ Ready (schema + service usage present)
- **Redo/checkpoint flows:** ✅ Ready
- **Preferences read endpoint:** ✅ Ready
- **Migration operational readiness:** 🟡 Blocked on shared migration execution confirmation
- **Metrics readiness:** 🟡 One required counter not incremented

---

## Blocking / Follow-up Items

1. Implement `preferences_loaded_per_run` increment path in runtime flow where preferences are loaded or surfaced.
2. Correct smoke-test runbook base URL to match service default (`5000`) or explicitly document variant.
3. Confirm shared migration was applied in environment before go-live.

---

## Recommended Go/No-Go

**No-Go for final rollout** until follow-up items above are closed.  
**Go for controlled staging verification** with explicit migration and metrics caveats.

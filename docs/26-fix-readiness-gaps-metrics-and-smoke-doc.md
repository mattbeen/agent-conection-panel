# Fix Plan — Readiness Gaps (Metrics + Smoke Test Runbook)

**Date:** 2026-05-05  
**Severity:** 🟠 Medium (release-readiness gap)  
**Repo:** `agent-panel`  
**Found by:** go-live readiness pass (`docs/25-go-live-readiness-checkpoint-preferences.md`)

---

## Problem

Two gaps prevent full go-live confidence:

1. `preferences_loaded_per_run` metric is defined but never incremented.
2. Smoke test doc uses `BASE_URL=http://localhost:3000`, while project defaults to port `5000`.

---

## Why this matters

- Missing metric increments create false confidence in observability.
- Port mismatch causes false negatives during validation and slows incident triage.

---

## Required Fixes

### Change 1 — Wire `preferences_loaded_per_run` counter

**Target files**
- `src/runs/runs.service.ts` and/or `src/memory/memory.service.ts`
- any flow where preferences are loaded or attached to run context

**Implementation requirement**
- Increment `this.metrics.preferencesLoadedPerRun.inc()` exactly once per run request path that successfully loads preferences.
- Do not increment if preference load fails before retrieval (or record separately if desired).
- Keep behavior non-blocking and backward-compatible.

**Acceptance criteria**
- Counter appears in `/metrics`.
- Counter value increases after preference-enabled run creation flow.
- Unit/integration test added to assert increment path.

---

### Change 2 — Fix smoke test base URL

**Target file**
- `docs/24-checkpoint-preferences-smoke-test.md`

**Implementation requirement**
- Change default:
  - from `http://localhost:3000`
  - to `http://localhost:5000`
- Optionally add note: adjust if custom `PORT` is configured.

**Acceptance criteria**
- Runbook is aligned with `README.md` default API port.
- Fresh operator can execute smoke steps without hidden port assumptions.

---

## Suggested Test Checklist for Coding Agent

1. Run build/test:
   - `npm run build`
   - `npm run test -- --runInBand`
2. Hit `/metrics` before and after a preference-loading run; verify increment delta.
3. Execute updated smoke-test curl commands with default local port.

---

## Out of Scope

- Preference extraction algorithm design.
- Shared worker migration ownership.
- Additional new metrics unrelated to this specific readiness gap.

# Go-Live Readiness Follow-up #2

**Date:** 2026-05-05  
**Scope:** Re-check of blockers from `docs/26-fix-readiness-gaps-metrics-and-smoke-doc.md`

---

## Outcome

**Status:** 🔴 No-Go (blockers still open)

---

## Re-Check Results

### 1) `preferences_loaded_per_run` increment wiring

- Check performed: search for `preferencesLoadedPerRun.inc` in `src/`
- Result: **not found**
- Impact: metric cannot validate real preference-loading runtime behavior.

### 2) Smoke test runbook base URL alignment

- File checked: `docs/24-checkpoint-preferences-smoke-test.md`
- Current value: `export BASE_URL="http://localhost:3000"`
- Expected default per repo README: `http://localhost:5000`
- Result: **not fixed**

### 3) Build/test health (regression check)

- `npm run build` ✅
- `npm run test -- --runInBand` ✅ (7/7 suites, 39/39 tests)

---

## Required Next Actions (Coding Agent)

1. Implement metric increment path for `preferences_loaded_per_run` in the runtime flow where preferences are loaded/surfaced.
2. Update smoke test default base URL in `docs/24-checkpoint-preferences-smoke-test.md` to port `5000` (with optional note for custom `PORT` override).
3. Add/adjust tests to assert metric increment behavior.

---

## Release Decision

Remain **No-Go** for production rollout until items above are completed and re-verified.

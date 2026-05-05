# Smoke Test — Checkpoint + Redo + Preferences

Run this after applying the shared migration from `docs/23-checkpoint-preferences-shared-migration.sql`.

## Prerequisites

- `agent-panel` is running locally.
- A valid JWT token is available.
- You have an existing `threadId`.
- You have at least one existing `runId` in that thread.

```bash
export BASE_URL="http://localhost:5000"
export TOKEN="<jwt>"
export THREAD_ID="<thread_id>"
export RUN_ID="<run_id>"
export CHECKPOINT_ID="chk_test_123"
```

Note: if you run with a custom `PORT`, set `BASE_URL` accordingly.

---

## 1) Backward compatibility (no checkpoint fields)

```bash
curl -sS -X POST "$BASE_URL/threads/$THREAD_ID/messages" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "message": "hello without checkpoint",
    "agentProfile": "swarm"
  }'
```

Expected:
- HTTP `202`
- Response includes `runId`, `threadId`, `status: queued`

---

## 2) Checkpoint-targeted run creation

```bash
curl -sS -X POST "$BASE_URL/threads/$THREAD_ID/messages" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"message\": \"redo from checkpoint\",
    \"agentProfile\": \"swarm\",
    \"checkpointId\": \"$CHECKPOINT_ID\",
    \"checkpointNs\": \"default\"
  }"
```

Expected:
- HTTP `202`
- Response includes new `runId`
- Backend emits `run.requested` with checkpoint target payload

---

## 3) Invalid checkpoint deterministic error

```bash
curl -sS -X POST "$BASE_URL/threads/$THREAD_ID/messages" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "message": "should fail",
    "agentProfile": "swarm",
    "checkpointId": "chk_does_not_exist"
  }'
```

Expected:
- Non-2xx status
- JSON body includes one of:
  - `CHECKPOINT_NOT_FOUND`
  - `CHECKPOINT_SCOPE_MISMATCH`
  - `CHECKPOINT_FORBIDDEN`

---

## 4) Admin redo endpoint

```bash
curl -sS -X POST "$BASE_URL/admin/runs/$RUN_ID/redo" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"source_checkpoint_id\": \"$CHECKPOINT_ID\",
    \"instruction\": \"redo with stricter constraints\",
    \"branch_mode\": \"branch\"
  }"
```

Expected:
- HTTP `202`
- Response includes new `runId`
- Response includes linkage metadata:
  - `checkpointId`
  - `redoOfRunId`
  - `redoSourceCheckpointId`
  - `branchMode`

---

## 5) Admin checkpoint introspection endpoint

```bash
curl -sS "$BASE_URL/admin/runs/$RUN_ID/checkpoints" \
  -H "Authorization: Bearer $TOKEN"
```

Expected:
- HTTP `200`
- Response shape:
  - `run_id`
  - `checkpoints[]` entries with `checkpoint_id` and optional metadata

---

## 6) Admin user preferences endpoint

```bash
export TARGET_USER_ID="<user_id>"
curl -sS "$BASE_URL/admin/users/$TARGET_USER_ID/preferences" \
  -H "Authorization: Bearer $TOKEN"
```

Expected:
- HTTP `200`
- Array of preference rows for the specified user in the same tenant

---

## 7) Prometheus counters

```bash
curl -sS "$BASE_URL/metrics" | rg "run_started_from_checkpoint_total|run_redo_total|run_redo_branch_total|checkpoint_validation_failed_total|preferences_loaded_per_run"
```

Expected:
- All counters are present.
- Counter values increase after the corresponding actions above.

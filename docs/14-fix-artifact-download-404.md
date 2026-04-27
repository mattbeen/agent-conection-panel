# Fix — Artifact Download Returns 404

**Date:** 2026-04-20
**Severity:** 🔴 High — UI/Slack can't download generated documents
**Repo:** `agent-panel`
**Symptom:** `GET /runs/:runId/artifact` returns `{"message": "No artifact for this run"}` even though the PDF exists in MinIO.

---

## Root Cause

The `run_events.payload` column stores the full `EventEnvelope`, not just the inner payload. The `artifact_uri` is nested one level deeper than the code reads:

```json
// What's stored in run_events.payload:
{
  "eventId": "...",
  "eventType": "run.completed",
  "payload": {                        ← envelope.payload
    "artifact_uri": "s3://...",       ← HERE
    "synthesis": "..."
  }
}
```

The code reads `payload.artifact_uri` (one level) but needs `payload.payload.artifact_uri` (two levels).

---

## Fix

**File:** `src/runs/runs.service.ts` — line 295

```typescript
// Before:
const artifactUri = (evt?.payload as any)?.artifact_uri;

// After:
const artifactUri = (evt?.payload as any)?.payload?.artifact_uri;
```

---

## Verification

```bash
curl http://localhost:5174/v1/agent-panel/runs/run_2f602865-9931-41d8-b364-d72295854f10/artifact \
  -H "Authorization: Bearer <token>" \
  -o report.pdf

file report.pdf
# → report.pdf: PDF document, version 1.7
```

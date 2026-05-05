# Fix — Handle Code-Generated Artifacts (Charts, Files)

**Date:** 2026-04-27
**Severity:** 🟠 Medium — code-generated charts/files not delivered to Slack or UI
**Repo:** `agent-panel`
**Depends on:** agent-worker doc 31, agent-swarm doc 07

---

## Problem

Workers now emit `artifact_uris` (plural) in `run.completed` for code-generated files (charts, CSVs). The panel only handles `artifact_uri` (singular, from doc_agent). Code-generated files are ignored.

---

## Fix (2 changes)

### Change 1 — Slack: upload code-generated artifacts

**File:** `src/slack/slack.service.ts` — in `postRunCompleted`, add after the existing block:

```typescript
  async postRunCompleted(run: ..., payload: any) {
    if (payload.artifact_uri) {
      await this.reply(run, '✅ Your report is ready.');
      await this.uploadArtifact(run, payload.artifact_uri);
    } else {
      let text = payload.synthesis || 'Run completed.';
      if (payload.sources?.length) {
        text += '\n\n*Sources:*\n';
        for (const s of payload.sources) {
          text += `• <${s.url}|${s.title}>\n`;
        }
      }
      await this.reply(run, text);
    }

    // Upload code-generated artifacts (charts, CSVs, etc.)
    if (payload.artifact_uris?.length) {
      for (const uri of payload.artifact_uris) {
        await this.uploadArtifact(run, uri);
      }
    }
  }
```

### Change 2 — API: list all artifacts for a run

**File:** `src/runs/runs.controller.ts` — add endpoint:

```typescript
  @Get(':id/artifacts')
  async listArtifacts(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.runsService.getArtifactUris(id, user.tenantId);
  }
```

**File:** `src/runs/runs.service.ts` — add method:

```typescript
  async getArtifactUris(runId: string, tenantId: string) {
    const [run] = await this.db.select({
      message: schema.runs.message,
    }).from(schema.runs)
      .where(and(eq(schema.runs.id, runId), eq(schema.runs.tenantId, tenantId)));

    if (!run) throw new NotFoundException(`Run ${runId} not found`);

    // Parse from the stored run.completed event
    const [event] = await this.db.select({
      payload: schema.runEvents.payload,
    }).from(schema.runEvents)
      .where(and(
        eq(schema.runEvents.runId, runId),
        eq(schema.runEvents.eventType, 'run.completed'),
      ))
      .limit(1);

    const payload = event?.payload as any || {};
    return {
      artifact_uri: payload.artifact_uri || null,
      artifact_uris: payload.artifact_uris || [],
    };
  }
```

---

## API

```
GET /runs/:id/artifacts
→ {
    "artifact_uri": "s3://agent-artifacts/runs/.../report.pdf",     // doc_agent (may be null)
    "artifact_uris": [                                               // code_executor
      "s3://agent-artifacts/runs/.../chart.png",
      "s3://agent-artifacts/runs/.../data.csv"
    ]
  }

GET /runs/:id/artifact           // existing — downloads artifact_uri (singular)
GET /runs/:id/artifact?key=...   // new option — download specific artifact by S3 key
```

---

## No changes needed

| Component | Why |
|---|---|
| Result listener | Passes payload through as-is |
| SSE stream | Forwards events from DB, payload-agnostic |
| Kafka consumers | Same envelope format |

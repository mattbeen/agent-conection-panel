# Conversation History Endpoint

**Date:** 2026-04-21
**Repo:** `agent-panel`
**Purpose:** UI needs to render the full chat history when a user opens a thread

---

## What's Needed

`GET /threads/:threadId/messages` — returns user/assistant message pairs for the thread, ordered chronologically.

---

## Implementation

### `src/threads/threads.controller.ts` — add endpoint

```typescript
@Get(':threadId/messages')
getMessages(
    @CurrentUser() user: JwtPayload,
    @Param('threadId') threadId: string,
) {
    return this.threads.getMessages(threadId, user.tenantId);
}
```

### `src/threads/threads.service.ts` — add method

```typescript
async getMessages(threadId: string, tenantId: string) {
    // Verify thread belongs to tenant
    await this.findById(threadId, tenantId);

    // Get all task runs for this thread (exclude reflection runs)
    const runs = await this.db.select({
        id: schema.runs.id,
        status: schema.runs.status,
        agentProfile: schema.runs.agentProfile,
        createdAt: schema.runs.createdAt,
        completedAt: schema.runs.completedAt,
        artifactUri: schema.runs.artifactUri,
    })
    .from(schema.runs)
    .where(and(
        eq(schema.runs.threadId, threadId),
        eq(schema.runs.tenantId, tenantId),
        eq(schema.runs.kind, 'task'),
    ))
    .orderBy(schema.runs.createdAt);

    const messages: Array<{
        role: 'user' | 'assistant';
        content: string;
        runId: string;
        artifactUri?: string;
        sources?: any[];
        status: string;
        createdAt: string;
    }> = [];

    for (const run of runs) {
        // Get user message from run.started event (first event has the request context)
        // Or from run.completed which has the full payload
        const [requestedEvent] = await this.db.select()
            .from(schema.runEvents)
            .where(and(
                eq(schema.runEvents.runId, run.id),
                eq(schema.runEvents.eventType, 'run.started'),
            ))
            .limit(1);

        // Get the user's original message from the run.requested Kafka event
        // It's stored in the first run_event or we can get it from the completed event
        const [completedEvent] = await this.db.select()
            .from(schema.runEvents)
            .where(and(
                eq(schema.runEvents.runId, run.id),
                eq(schema.runEvents.eventType, 'run.completed'),
            ))
            .limit(1);

        // User message — extract from the messages in the completed payload
        // or from a dedicated field. Simplest: store it on the runs table.
        // For now, get it from the Kafka envelope stored in run_events
        const allEvents = await this.db.select()
            .from(schema.runEvents)
            .where(eq(schema.runEvents.runId, run.id))
            .orderBy(schema.runEvents.sequence)
            .limit(1);

        // The first event's envelope has the original message in correlationId context
        // But the cleanest source is the run_events payload
        // Actually — we need to store the user message on the runs table

        // For now, extract from completed event's synthesis context
        const completedPayload = (completedEvent?.payload as any)?.payload;

        if (completedPayload?.synthesis) {
            messages.push({
                role: 'assistant',
                content: completedPayload.synthesis,
                runId: run.id,
                artifactUri: completedPayload.artifact_uri || undefined,
                sources: completedPayload.sources || [],
                status: run.status,
                createdAt: run.completedAt || run.createdAt,
            });
        } else if (run.status === 'failed') {
            messages.push({
                role: 'assistant',
                content: `Run failed: ${run.errorMessage || 'Unknown error'}`,
                runId: run.id,
                status: 'failed',
                createdAt: run.completedAt || run.createdAt,
            });
        }
    }

    return messages;
}
```

This is incomplete — it only returns assistant messages because the user's original message isn't stored on the `runs` table. Let me fix that properly.

---

## Better Approach: Store user message on runs table

### Migration

```sql
ALTER TABLE runs ADD COLUMN IF NOT EXISTS message TEXT;
```

### Update Drizzle schema

```typescript
// In runs table definition:
message: text('message'),
```

### Update `RunsService.create` and `createFromSlack`

```typescript
// In create():
await this.db.insert(schema.runs).values({
    id: runId,
    threadId,
    tenantId,
    userId,
    status: 'queued',
    agentProfile,
    workspaceId,
    checkpointNs,
    message,          // ADD — store the user's message
});

// In createFromSlack():
await this.db.insert(schema.runs).values({
    // ... existing fields ...
    message: opts.prompt,  // ADD
});
```

### Clean `getMessages` implementation

```typescript
async getMessages(threadId: string, tenantId: string) {
    await this.findById(threadId, tenantId);

    const runs = await this.db.select()
        .from(schema.runs)
        .where(and(
            eq(schema.runs.threadId, threadId),
            eq(schema.runs.tenantId, tenantId),
            eq(schema.runs.kind, 'task'),
        ))
        .orderBy(schema.runs.createdAt);

    const messages = [];

    for (const run of runs) {
        // User message
        if (run.message) {
            messages.push({
                role: 'user',
                content: run.message,
                runId: run.id,
                createdAt: run.createdAt,
            });
        }

        // Assistant response
        if (run.status === 'completed') {
            const [evt] = await this.db.select()
                .from(schema.runEvents)
                .where(and(
                    eq(schema.runEvents.runId, run.id),
                    eq(schema.runEvents.eventType, 'run.completed'),
                ))
                .limit(1);

            const payload = (evt?.payload as any)?.payload;
            messages.push({
                role: 'assistant',
                content: payload?.synthesis || 'Run completed.',
                runId: run.id,
                artifactUri: payload?.artifact_uri || null,
                sources: payload?.sources || [],
                createdAt: run.completedAt || run.createdAt,
            });
        } else if (run.status === 'failed') {
            messages.push({
                role: 'assistant',
                content: `Error: ${run.errorMessage || 'Unknown error'}`,
                runId: run.id,
                status: 'failed',
                createdAt: run.completedAt || run.createdAt,
            });
        } else if (run.status === 'running' || run.status === 'queued') {
            messages.push({
                role: 'assistant',
                content: null,
                runId: run.id,
                status: run.status,
                createdAt: run.createdAt,
            });
        }
    }

    return { threadId, messages };
}
```

---

## Response Format

```json
{
  "threadId": "thread_abc123",
  "messages": [
    {
      "role": "user",
      "content": "Analyze NVIDIA competition",
      "runId": "run_001",
      "createdAt": "2026-04-21T10:00:00Z"
    },
    {
      "role": "assistant",
      "content": "# NVIDIA Competition Analysis\n\n...",
      "runId": "run_001",
      "artifactUri": null,
      "sources": [{"id": "src-ddg-1", "title": "...", "url": "..."}],
      "createdAt": "2026-04-21T10:00:45Z"
    },
    {
      "role": "user",
      "content": "Generate a PDF for me",
      "runId": "run_002",
      "createdAt": "2026-04-21T10:01:00Z"
    },
    {
      "role": "assistant",
      "content": "✅ Your report is ready.",
      "runId": "run_002",
      "artifactUri": "s3://agent-artifacts/ws_thread_.../report.pdf",
      "sources": [],
      "createdAt": "2026-04-21T10:01:30Z"
    }
  ]
}
```

The UI renders this as a chat — user messages on the right, assistant messages on the left, with download buttons for `artifactUri` entries.

---

## Implementation Order

| Step | What | Effort |
|---|---|---|
| 1 | Migration: `ALTER TABLE runs ADD COLUMN message TEXT` | 2 min |
| 2 | Drizzle schema: add `message` to runs | 1 min |
| 3 | `RunsService.create` + `createFromSlack`: store message | 5 min |
| 4 | `ThreadsService.getMessages`: new method | 15 min |
| 5 | `ThreadsController`: add `GET :threadId/messages` | 2 min |

**Total: ~25 minutes**

---

## Verification

```bash
# Create thread + send message
curl -X POST .../threads -H "Authorization: Bearer <token>" -d '{"title":"Test"}'
curl -X POST .../threads/<id>/messages -H "Authorization: Bearer <token>" \
  -d '{"message":"Analyze Tesla","agentProfile":"research-agent"}'

# Wait for completion, then:
curl .../threads/<id>/messages -H "Authorization: Bearer <token>"
# → { threadId, messages: [{role:"user",...},{role:"assistant",...}] }
```

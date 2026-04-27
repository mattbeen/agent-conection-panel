# Memory & Reflection — Panel Implementation Plan

**Date:** 2026-04-20
**Repo:** `agent-panel` (NestJS)
**Depends on:** Shared migration `005_memory_tables.sql` (in agent-worker repo)
**Counterpart:** `agent-worker/docs/23-memory-worker-plan.md`

---

## 1. Overview

The panel's role in the memory system:

1. **Spawn reflection runs** after task runs complete
2. **Expose memory CRUD** for admin/UI to view and delete memories
3. **Pass `kind` and `parentRunId`** in Kafka events
4. **Suppress Slack posts** for reflection runs

---

## 2. Drizzle Schema Updates

### `src/db/schema.ts`

Add new tables and columns:

```typescript
// ── thread_summaries ─────────────────────────────────
export const threadSummaries = pgTable(
  'thread_summaries',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    threadId: text('thread_id').notNull(),
    runId: text('run_id').notNull(),
    summary: text('summary').notNull(),
    tokensEstimate: integer('tokens_estimate'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
  },
  (t) => [index('thread_summaries_thread_idx').on(t.threadId, t.createdAt)],
);

// ── long_term_memories ───────────────────────────────
export const longTermMemories = pgTable(
  'long_term_memories',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id'),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    metadata: jsonb('metadata').notNull().default('{}'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
    lastAccessedAt: timestamp('last_accessed_at', tz),
  },
  (t) => [
    index('ltm_tenant_user_kind_idx').on(t.tenantId, t.userId, t.kind),
    uniqueIndex('ltm_unique_title_idx').on(t.tenantId, t.userId, t.kind, t.title),
  ],
);

// ── runs table additions ─────────────────────────────
// Add to existing runs table definition:
kind: text('kind').notNull().default('task'),
parentRunId: text('parent_run_id'),
```

---

## 3. Kafka Event Schema Updates

### `src/shared/events/event-types.ts`

Add `kind` and `parentRunId` to `RunRequestedPayload`:

```typescript
export interface RunRequestedPayload {
  message: string;
  agentProfile: string;
  workspaceId: string;
  checkpointNs?: string;
  requestedBy: string;
  kind?: string;           // NEW — "task" | "reflection"
  parentRunId?: string;    // NEW — set for reflection runs
  metadata?: Record<string, unknown>;
}
```

---

## 4. Spawn Reflection Runs

### `src/runs/result-events.listener.ts`

Add reflection spawning to `onCompleted`:

```typescript
@OnEvent('run.result.run.completed')
async onCompleted(envelope: EventEnvelope<RunCompletedPayload>) {
    const run = await this.runsService.findById(envelope.runId, envelope.tenantId);
    if (run.status === 'cancelling') {
        this.logger.log(`Dropping run.completed for ${envelope.runId} — cancelling wins`);
        return;
    }
    await this.runsService.transitionStatus(envelope.runId, 'running', 'completed', {
        completedAt: envelope.occurredAt,
    });

    if (run.source === 'slack') {
        this.logger.log(`Posting Slack result for run ${envelope.runId}`);
        await this.slack.postRunCompleted(run, envelope.payload);
    }

    // Spawn reflection run (only for task runs)
    if (run.kind === 'task' || !run.kind) {
        await this.runsService.spawnReflection(run);
    }
}
```

### `src/runs/runs.service.ts` — add `spawnReflection`

```typescript
async spawnReflection(parentRun: {
    id: string; tenantId: string; userId: string;
    threadId: string; agentProfile: string;
}) {
    const runId = `run_${crypto.randomUUID()}`;

    await this.db.insert(schema.runs).values({
        id: runId,
        threadId: parentRun.threadId,
        tenantId: parentRun.tenantId,
        userId: parentRun.userId,
        status: 'queued',
        agentProfile: parentRun.agentProfile,
        workspaceId: `ws_${parentRun.threadId}`,
        checkpointNs: 'reflection',
        source: 'system',
        kind: 'reflection',
        parentRunId: parentRun.id,
    });

    const envelope: EventEnvelope<RunRequestedPayload> = {
        eventId: crypto.randomUUID(),
        eventType: 'run.requested',
        eventVersion: 1,
        occurredAt: new Date().toISOString(),
        tenantId: parentRun.tenantId,
        userId: parentRun.userId,
        threadId: parentRun.threadId,
        runId,
        correlationId: `reflection:${parentRun.id}`,
        producer: 'node-control-plane',
        payload: {
            message: '(reflection)',
            agentProfile: parentRun.agentProfile,
            workspaceId: `ws_${parentRun.threadId}`,
            checkpointNs: 'reflection',
            requestedBy: 'system',
            kind: 'reflection',
            parentRunId: parentRun.id,
        },
    };

    await this.kafka.publish(TOPICS.RUN_REQUESTED, parentRun.threadId, envelope);
    this.logger.log(`Spawned reflection run ${runId} for parent ${parentRun.id}`);
}
```

---

## 5. Suppress Slack for Reflection Runs

### `src/runs/result-events.listener.ts`

The existing `onCompleted` already checks `run.source === 'slack'`. Reflection runs have `source: 'system'` — they won't trigger Slack posts. No change needed.

For the `onFailed` handler, same logic applies — reflection failures are silent.

---

## 6. Memory Admin Endpoints

### `src/memory/memory.module.ts` — new module

```typescript
import { Module } from '@nestjs/common';
import { MemoryController } from './memory.controller';
import { MemoryService } from './memory.service';

@Module({
    controllers: [MemoryController],
    providers: [MemoryService],
    exports: [MemoryService],
})
export class MemoryModule {}
```

### `src/memory/memory.service.ts`

```typescript
import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';

@Injectable()
export class MemoryService {
    constructor(@Inject(DB) private readonly db: Db) {}

    async getThreadSummaries(tenantId: string, threadId: string, limit = 10) {
        return this.db.select().from(schema.threadSummaries)
            .where(and(
                eq(schema.threadSummaries.tenantId, tenantId),
                eq(schema.threadSummaries.threadId, threadId),
            ))
            .orderBy(desc(schema.threadSummaries.createdAt))
            .limit(limit);
    }

    async getLongTermMemories(tenantId: string, userId?: string) {
        const conditions = [eq(schema.longTermMemories.tenantId, tenantId)];
        if (userId) conditions.push(eq(schema.longTermMemories.userId, userId));
        return this.db.select().from(schema.longTermMemories)
            .where(and(...conditions))
            .orderBy(desc(schema.longTermMemories.createdAt));
    }

    async deleteMemory(tenantId: string, memoryId: string) {
        const [deleted] = await this.db.delete(schema.longTermMemories)
            .where(and(
                eq(schema.longTermMemories.id, memoryId),
                eq(schema.longTermMemories.tenantId, tenantId),
            ))
            .returning();
        if (!deleted) throw new NotFoundException('Memory not found');
        return deleted;
    }
}
```

### `src/memory/memory.controller.ts`

```typescript
import { Controller, Get, Delete, Param, Query } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { MemoryService } from './memory.service';

@Controller('memory')
export class MemoryController {
    constructor(private readonly memory: MemoryService) {}

    @Get('threads/:threadId/summaries')
    getSummaries(
        @CurrentUser() user: JwtPayload,
        @Param('threadId') threadId: string,
        @Query('limit') limit?: string,
    ) {
        return this.memory.getThreadSummaries(user.tenantId, threadId, Number(limit) || 10);
    }

    @Get('long-term')
    getLongTerm(@CurrentUser() user: JwtPayload) {
        return this.memory.getLongTermMemories(user.tenantId, user.sub);
    }

    @Delete('long-term/:id')
    deleteMemory(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
        return this.memory.deleteMemory(user.tenantId, id);
    }
}
```

Register in `AppModule`:

```typescript
imports: [
    // ... existing ...
    MemoryModule,
],
```

---

## 7. Implementation Order

| Step | Files | Effort |
|---|---|---|
| 1 | Run migration `005_memory_tables.sql` (shared) | 5 min |
| 2 | `src/db/schema.ts` — add tables + runs columns | 10 min |
| 3 | `src/shared/events/event-types.ts` — add `kind`, `parentRunId` | 2 min |
| 4 | `src/runs/runs.service.ts` — add `spawnReflection` | 10 min |
| 5 | `src/runs/result-events.listener.ts` — call `spawnReflection` on task completion | 5 min |
| 6 | `src/memory/` — new module with service + controller | 20 min |
| 7 | `src/app.module.ts` — register `MemoryModule` | 1 min |
| 8 | Test: task run → verify reflection run spawned | 5 min |
| 9 | Test: `GET /memory/long-term` + `DELETE` | 5 min |

**Total: ~1 hour**

---

## 8. Verification

| Test | Expected |
|---|---|
| Task run completes | Panel spawns reflection run, Kafka receives `run.requested` with `kind: "reflection"` |
| Reflection run completes | No Slack post (source is `system`) |
| Reflection-of-reflection | Panel skips — `run.kind === 'task'` guard prevents recursion |
| `GET /memory/threads/:id/summaries` | Returns summaries written by reflection runs |
| `GET /memory/long-term` | Returns facts for the authenticated user's tenant |
| `DELETE /memory/long-term/:id` | Removes the memory, subsequent retrieval excludes it |
| Run cancellation during reflection | Reflection run fails gracefully, no impact on parent |

# HITL Approval — Agent Panel Implementation Plan

**Date:** 2026-04-17
**Repo:** `agent-panel` (NestJS)
**Depends on:** Shared migration `004_approvals_v2.sql` (run first)
**Counterpart:** `agent-worker/docs/14-hitl-worker-plan.md`

---

## Shared Context

### Design Decisions

| Question | Decision |
|---|---|
| Event format | Keep existing `EventEnvelope` with `eventType` + `payload` |
| REST API | Keep single `POST /approvals/:id/resolve` with `decision` in body |
| Expiry ownership | Panel owns expiry via `ApprovalsScheduler` (moved from worker) |
| Rejection behavior (v1) | Fail the run with feedback |

### Shared Migration (run before any code changes)

**File:** `migrations/004_approvals_v2.sql` (lives in agent-worker repo, shared DB)

```sql
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS thread_id TEXT;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS tool_name TEXT;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS tool_input_json JSONB;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS reasoning TEXT;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS risk_level TEXT;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS requested_by_agent TEXT;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS feedback TEXT;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

UPDATE approvals a SET thread_id = r.thread_id
FROM runs r WHERE a.run_id = r.id AND a.thread_id IS NULL;

ALTER TABLE approvals ALTER COLUMN thread_id SET NOT NULL;

ALTER TABLE approvals ADD CONSTRAINT approvals_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled'));

CREATE INDEX IF NOT EXISTS idx_approvals_expires_at ON approvals (expires_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_approvals_thread_id ON approvals (thread_id);

ALTER TABLE runs ADD COLUMN IF NOT EXISTS waiting_reason TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS last_approval_id TEXT;
```

### Kafka Event Contracts

**`approval.requested`** (worker → panel) — panel consumes this:
```json
{
  "eventId": "...", "eventType": "approval.requested", "eventVersion": 1,
  "tenantId": "...", "userId": "...", "threadId": "...", "runId": "...",
  "correlationId": "...", "producer": "python-worker",
  "payload": {
    "approvalId": "...",
    "actionType": "send_message",
    "toolName": "slack.send_message",
    "toolInput": { "channel": "C123", "text": "Proposed message" },
    "summary": "Send message to #general",
    "reasoning": "This sends an external message.",
    "riskLevel": "medium",
    "requestedByAgent": "research_agent",
    "expiresAt": "2026-04-17T13:00:00Z"
  }
}
```

**`approval.resolved`** (panel → worker) — panel publishes this:
```json
{
  "eventId": "...", "eventType": "approval.resolved", "eventVersion": 1,
  "tenantId": "...", "userId": "...", "threadId": "...", "runId": "...",
  "correlationId": "...", "producer": "node-control-plane",
  "payload": {
    "approvalId": "...",
    "decision": "approved",
    "reviewedByUserId": "...",
    "feedback": "Looks good.",
    "resolvedAt": "2026-04-17T12:05:00Z"
  }
}
```

---

## Panel Changes

### Step 1 — Update `ApprovalsConsumer` event filter

**File:** `src/kafka/consumers/approvals.consumer.ts`

The worker now sends `eventType: "approval.requested"` instead of `eventType: "approval.required"`.

```typescript
// Before:
if (normalized.eventType !== 'approval.required') {

// After:
if (normalized.eventType !== 'approval.requested') {
```

### Step 2 — Update `ApprovalsService.createFromWorkerEvent`

**File:** `src/approvals/approvals.service.ts`

Persist the richer payload fields. Use transaction for atomicity. Handle idempotency via `onConflictDoNothing`.

```typescript
async createFromWorkerEvent(event: EventEnvelope) {
  const p = event.payload;
  return this.db.transaction(async (tx) => {
    const approval = await tx.insert(schema.approvals).values({
      id: p.approvalId ?? randomUUID(),
      tenantId: event.tenantId,
      threadId: event.threadId,
      runId: event.runId,
      status: 'pending',
      actionType: p.actionType,
      toolName: p.toolName,
      toolInputJson: p.toolInput,
      summary: p.summary,
      reasoning: p.reasoning,
      riskLevel: p.riskLevel ?? 'medium',
      requestedByAgent: p.requestedByAgent,
      expiresAt: p.expiresAt ? new Date(p.expiresAt) : new Date(Date.now() + 30 * 60_000),
    }).onConflictDoNothing().returning();

    if (approval.length === 0) return null; // duplicate — already exists

    await tx.update(schema.runs).set({
      status: 'waiting_approval',
      waitingReason: `Approval required: ${p.actionType}`,
      lastApprovalId: approval[0].id,
      updatedAt: new Date(),
    }).where(eq(schema.runs.id, event.runId));

    return approval[0];
  });
}
```

### Step 3 — Update `ApprovalsService.resolve` to publish proper envelope

**File:** `src/approvals/approvals.service.ts`

Replace the current `approval.resolved` event with the new envelope format using `decision` instead of `status`, and include `feedback`:

```typescript
async resolve(approvalId, tenantId, userId, decision, feedback?) {
  const [approval] = await this.db.select().from(schema.approvals)
    .where(and(eq(schema.approvals.id, approvalId), eq(schema.approvals.tenantId, tenantId)));

  if (!approval) throw new NotFoundException(`Approval ${approvalId} not found`);
  if (approval.status !== 'pending') throw new BadRequestException('Approval already resolved');

  const now = new Date().toISOString();
  const [updated] = await this.db.update(schema.approvals).set({
    status: decision,
    reviewedByUserId: userId,
    reviewedAt: now,
    feedback: feedback ?? null,
    updatedAt: now,
  }).where(and(
    eq(schema.approvals.id, approvalId),
    eq(schema.approvals.status, 'pending'),
  )).returning();

  if (!updated) return approval; // race — already resolved

  // Update run status
  if (decision === 'approved') {
    await this.db.update(schema.runs).set({
      status: 'queued', waitingReason: null, updatedAt: now,
    }).where(eq(schema.runs.id, updated.runId));
  } else {
    await this.db.update(schema.runs).set({
      status: 'failed', errorCode: `APPROVAL_${decision.toUpperCase()}`,
      errorMessage: feedback ?? `Approval ${decision}`, updatedAt: now,
    }).where(eq(schema.runs.id, updated.runId));
  }

  const [run] = await this.db.select({ threadId: schema.runs.threadId })
    .from(schema.runs).where(eq(schema.runs.id, updated.runId));

  await this.kafka.publish(TOPICS.RUN_APPROVALS, run.threadId, {
    eventId: randomUUID(),
    eventType: 'approval.resolved',
    eventVersion: 1,
    occurredAt: now,
    tenantId,
    userId,
    threadId: run.threadId,
    runId: updated.runId,
    correlationId: randomUUID(),
    producer: 'node-control-plane',
    payload: {
      approvalId,
      decision,
      reviewedByUserId: userId,
      feedback: feedback ?? null,
      resolvedAt: now,
    },
  });

  return updated;
}
```

### Step 4 — Add `ApprovalsScheduler` for expiry

**New file:** `src/approvals/approvals.scheduler.ts`

```typescript
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ApprovalsService } from './approvals.service';

@Injectable()
export class ApprovalsScheduler {
  private readonly logger = new Logger(ApprovalsScheduler.name);

  constructor(private readonly approvals: ApprovalsService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async expirePending() {
    try {
      const count = await this.approvals.expirePendingApprovals();
      if (count > 0) this.logger.log(`Expired ${count} approvals`);
    } catch (err) {
      this.logger.error('Expiry job failed', err);
    }
  }
}
```

**Add to `ApprovalsService`:**

```typescript
async expirePendingApprovals(): Promise<number> {
  const now = new Date();
  const expired = await this.db.update(schema.approvals).set({
    status: 'expired',
    resolvedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  }).where(and(
    eq(schema.approvals.status, 'pending'),
    lte(schema.approvals.expiresAt, now),
  )).returning();

  for (const a of expired) {
    await this.db.update(schema.runs).set({
      status: 'failed',
      errorCode: 'APPROVAL_EXPIRED',
      errorMessage: 'Approval expired without review.',
      updatedAt: now.toISOString(),
    }).where(eq(schema.runs.id, a.runId));

    await this.kafka.publish(TOPICS.RUN_APPROVALS, a.threadId, {
      eventId: randomUUID(),
      eventType: 'approval.resolved',
      eventVersion: 1,
      occurredAt: now.toISOString(),
      tenantId: a.tenantId,
      userId: 'system',
      threadId: a.threadId,
      runId: a.runId,
      correlationId: randomUUID(),
      producer: 'node-control-plane',
      payload: {
        approvalId: a.id,
        decision: 'expired',
        reviewedByUserId: 'system',
        feedback: 'Approval expired without review.',
        resolvedAt: now.toISOString(),
      },
    });
  }

  return expired.length;
}
```

**Register in `ApprovalsModule`:**

```typescript
import { ApprovalsScheduler } from './approvals.scheduler';

@Module({
  imports: [RunsModule, ScheduleModule.forRoot()],
  controllers: [ApprovalsController],
  providers: [ApprovalsService, ApprovalEventsListener, ApprovalsScheduler],
  exports: [ApprovalsService],
})
export class ApprovalsModule {}
```

**Add `@nestjs/schedule` dependency if not already installed:**

```bash
npm install @nestjs/schedule
```

### Step 5 — Add cancellation cascade

Wherever run cancellation happens (likely in `RunsService` or a cancel endpoint), add:

```typescript
// After setting run status to 'cancelled':
await this.db.update(schema.approvals).set({
  status: 'cancelled',
  resolvedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}).where(and(
  eq(schema.approvals.runId, runId),
  eq(schema.approvals.status, 'pending'),
));
```

### Step 6 — Update Drizzle schema for new columns

**File:** `src/db/schema.ts` (or wherever your Drizzle schema is defined)

Add the new columns to the `approvals` table definition:

```typescript
// Add to existing approvals table:
threadId: text('thread_id').notNull(),
toolName: text('tool_name'),
toolInputJson: jsonb('tool_input_json'),
reasoning: text('reasoning'),
riskLevel: text('risk_level'),
requestedByAgent: text('requested_by_agent'),
feedback: text('feedback'),
expiresAt: timestamp('expires_at', { withTimezone: true }),

// Add to existing runs table:
waitingReason: text('waiting_reason'),
lastApprovalId: text('last_approval_id'),
```

---

## Implementation Order

```
1. Run migration 004_approvals_v2.sql (shared)
2. Step 6 — Update Drizzle schema (must be first — other steps depend on it)
3. Step 1 — Consumer filter update (quick, independent)
4. Step 2 — createFromWorkerEvent (depends on step 6)
5. Step 3 — resolve with proper envelope (depends on step 6)
6. Step 4 — ApprovalsScheduler (depends on step 6)
7. Step 5 — Cancellation cascade (independent)
```

Steps 1, 3, and 7 can be done in parallel.

**Estimated effort: ~1.5 hours**

---

## Verification (panel side only)

| Test | How | Expected |
|---|---|---|
| Consume approval request | Publish `approval.requested` to Kafka manually | Panel creates DB row, run transitions to `waiting_approval` |
| Idempotent consume | Publish same event twice | Only one DB row created |
| Approve via REST | `POST /approvals/:id/resolve` with `decision: "approved"` | DB updated, `approval.resolved` published to Kafka |
| Reject via REST | `POST /approvals/:id/resolve` with `decision: "rejected", feedback: "..."` | DB updated, run set to `failed`, event published |
| Double resolve | Call resolve twice on same approval | Second call returns `BadRequestException` |
| Expiry | Create approval with `expiresAt` 1 minute in the past, wait for cron | Status set to `expired`, run failed, event published |
| Cancellation cascade | Cancel a run with pending approval | Approval status set to `cancelled` |
| Tenant isolation | Try to resolve approval from different tenant | `NotFoundException` |

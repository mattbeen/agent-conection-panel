# Convention-Based Kafka Topic Routing

**Date:** 2026-04-27
**Scope:** `agent-panel` only — workers don't change
**Purpose:** Route run requests to the correct worker via Kafka topics based on `agentProfile`

---

## Convention

```
agent.{worker_name}.requested
agent.{worker_name}.events
agent.{worker_name}.results
agent.{worker_name}.approvals
agent.deadletter                  (shared)
```

| Worker | Prefix | Profiles |
|---|---|---|
| agent-worker | `agent.run` | `research-agent`, `code-agent` |
| agent-swarm | `agent.swarm` | `swarm` |

Adding a future worker = one line in the profile map.

---

## Changes

### 1. New file: `src/kafka/topic-routing.ts`

```typescript
/**
 * Convention-based topic routing.
 * Add new workers: one entry in PROFILE_TO_WORKER.
 */
const PROFILE_TO_WORKER: Record<string, string> = {
    'research-agent': 'run',
    'code-agent': 'run',
    'swarm': 'swarm',
};

export function getTopics(agentProfile: string) {
    const worker = PROFILE_TO_WORKER[agentProfile] || 'run';
    return {
        requested: `agent.${worker}.requested`,
        events: `agent.${worker}.events`,
        results: `agent.${worker}.results`,
        approvals: `agent.${worker}.approvals`,
    };
}

export function getAllResultTopics(): string[] {
    const workers = [...new Set(Object.values(PROFILE_TO_WORKER))];
    return workers.map(w => `agent.${w}.results`);
}

export function getAllEventTopics(): string[] {
    const workers = [...new Set(Object.values(PROFILE_TO_WORKER))];
    return workers.map(w => `agent.${w}.events`);
}

export function getAllApprovalTopics(): string[] {
    const workers = [...new Set(Object.values(PROFILE_TO_WORKER))];
    return workers.map(w => `agent.${w}.approvals`);
}
```

### 2. Update `RunsService` — publish to correct topic

**File:** `src/runs/runs.service.ts`

```typescript
import { getTopics } from '../kafka/topic-routing';

// In create():
const topics = getTopics(agentProfile);
await this.kafka.publish(topics.requested, threadId, envelope);

// In createFromSlack():
const topics = getTopics(agentProfile);
await this.kafka.publish(topics.requested, threadId, envelope);

// In spawnReflection():
const topics = getTopics(parentRun.agentProfile);
await this.kafka.publish(topics.requested, parentRun.threadId, envelope);
```

### 3. Update result consumer — subscribe to all worker topics

**File:** `src/kafka/consumers/run-results.consumer.ts`

```typescript
import { getAllResultTopics } from '../topic-routing';

async onModuleInit() {
    await this.consumer.subscribe(
        getAllResultTopics(),
        'results',
        async ({ batch, resolveOffset, heartbeat }) => { /* unchanged handler */ },
    );
}
```

### 4. Update events consumer

**File:** `src/kafka/consumers/run-events.consumer.ts`

```typescript
import { getAllEventTopics } from '../topic-routing';

async onModuleInit() {
    await this.consumer.subscribe(
        getAllEventTopics(),
        'events',
        async ({ batch, resolveOffset, heartbeat }) => { /* unchanged handler */ },
    );
}
```

### 5. Update approvals consumer

**File:** `src/kafka/consumers/approvals.consumer.ts`

```typescript
import { getAllApprovalTopics } from '../topic-routing';

async onModuleInit() {
    await this.consumer.subscribe(
        getAllApprovalTopics(),
        'approvals',
        async ({ batch, resolveOffset, heartbeat }) => { /* unchanged handler */ },
    );
}
```

### 6. Update approval resolve — publish to correct topic

**File:** `src/approvals/approvals.service.ts`

```typescript
import { getTopics } from '../kafka/topic-routing';

// In resolve():
const run = await this.db.select().from(schema.runs).where(eq(schema.runs.id, updated.runId));
const topics = getTopics(run.agentProfile);
await this.kafka.publish(topics.approvals, run.threadId, envelope);
```

### 7. Remove hardcoded topic constants (optional cleanup)

**File:** `src/kafka/kafka.producer.ts`

```typescript
// Remove or keep as aliases:
export const TOPICS = {
    DEADLETTER: 'agent.deadletter',
    // Legacy — use getTopics() instead:
    RUN_REQUESTED: 'agent.run.requested',
    RUN_EVENTS: 'agent.run.events',
    RUN_RESULTS: 'agent.run.results',
    RUN_APPROVALS: 'agent.run.approvals',
};
```

---

## Adding a New Worker (future)

Example: `agent-analyst` with profile `"analyst"`.

**One change in agent-panel:**

```typescript
// src/kafka/topic-routing.ts
const PROFILE_TO_WORKER: Record<string, string> = {
    'research-agent': 'run',
    'code-agent': 'run',
    'swarm': 'swarm',
    'analyst': 'analyst',        // ← add this line
};
```

That's it. The `getAll*Topics()` functions automatically include `agent.analyst.results`, `agent.analyst.events`, etc. in all consumer subscriptions.

**No changes to:** UI, result handlers, Slack service, SSE stream, admin endpoints, approval flow.

---

## What Doesn't Change

| Component | Changes? | Why |
|---|---|---|
| agent-worker | No | Still subscribes to `agent.run.requested` |
| agent-swarm | No | Still subscribes to `agent.swarm.requested` |
| UI | No | Talks to panel REST API, not Kafka |
| Result handlers | No | Same `EventEnvelope` format from all workers |
| Slack service | No | Reads from `run.completed` payload, doesn't care which worker produced it |
| SSE stream | No | Forwards events from DB, topic-agnostic |
| Admin endpoints | No | Queries `runs` and `run_events` tables |

---

## Verification

```bash
# 1. Send to agent-worker
curl -X POST .../threads/<id>/messages \
  -d '{"message":"Analyze Tesla","agentProfile":"research-agent"}'
# Check Kafka UI: message appears in agent.run.requested

# 2. Send to agent-swarm
curl -X POST .../threads/<id>/messages \
  -d '{"message":"Compare 5 companies","agentProfile":"swarm"}'
# Check Kafka UI: message appears in agent.swarm.requested

# 3. Both results consumed
# Check panel logs: both run.completed events processed regardless of source topic
```

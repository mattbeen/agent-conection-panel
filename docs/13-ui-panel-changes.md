# UI Support — Required Changes on agent-panel

**Date:** 2026-04-20
**Repo:** `agent-panel`
**Companion:** `docs/12-ui-api-reference.md` (API reference for UI developers)

---

## Overview

The panel already has ~90% of the API surface a UI needs. This document covers the 4 changes required to complete it.

| Change | What | Effort |
|---|---|---|
| 1 | `GET /threads` — list threads | 10 min |
| 2 | `GET /runs/:runId/artifact` — download files | 15 min |
| 3 | `GET /approvals` + `GET /approvals/:id` — approval inbox | 10 min |
| 4 | CORS configuration | 2 min |

**Total: ~40 minutes**

---

## Change 1 — List threads endpoint

The UI needs a thread list for the sidebar.

### `src/threads/threads.controller.ts`

Add before the existing `@Post()`:

```typescript
import { desc } from 'drizzle-orm';

@Get()
list(@CurrentUser() user: JwtPayload) {
    return this.threads.listByUser(user.tenantId, user.sub);
}
```

Add `Get` to the imports:

```typescript
import { Controller, Post, Get, Param, Body, HttpCode } from '@nestjs/common';
```

### `src/threads/threads.service.ts`

Add:

```typescript
import { desc } from 'drizzle-orm';

async listByUser(tenantId: string, userId: string) {
    return this.db.select().from(schema.threads)
        .where(and(
            eq(schema.threads.tenantId, tenantId),
            eq(schema.threads.userId, userId),
            eq(schema.threads.status, 'active'),
        ))
        .orderBy(desc(schema.threads.updatedAt))
        .limit(50);
}
```

---

## Change 2 — Artifact download endpoint

The UI needs to download generated documents. The `artifact_uri` in run events is an `s3://` URI that the browser can't access directly. The panel proxies the download.

### `src/runs/runs.controller.ts`

Add:

```typescript
import { Res } from '@nestjs/common';
import type { Response } from 'express';

@Get(':runId/artifact')
async downloadArtifact(
    @CurrentUser() user: JwtPayload,
    @Param('runId') runId: string,
    @Res() res: Response,
) {
    const { stream, filename, contentType } = await this.runs.getArtifact(runId, user.tenantId);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    stream.pipe(res);
}
```

### `src/runs/runs.service.ts`

Add S3 client (same pattern as `slack.service.ts`):

```typescript
import { ConfigService } from '@nestjs/config';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';

// In constructor:
private readonly s3: S3Client;
private readonly bucket: string;

constructor(
    @Inject(DB) private readonly db: Db,
    private readonly kafka: KafkaProducerService,
    private readonly metrics: MetricsService,
    private readonly threads: ThreadsService,
    private readonly config: ConfigService,    // ADD
) {
    this.s3 = new S3Client({
        endpoint: this.config.get('S3_ENDPOINT_URL', 'http://localhost:9000'),
        region: 'us-east-1',
        credentials: {
            accessKeyId: this.config.get('S3_ACCESS_KEY', 'minioadmin'),
            secretAccessKey: this.config.get('S3_SECRET_KEY', 'minioadmin'),
        },
        forcePathStyle: true,
    });
    this.bucket = this.config.get('ARTIFACT_BUCKET', 'agent-artifacts');
}
```

Add the method:

```typescript
async getArtifact(runId: string, tenantId: string) {
    const run = await this.findById(runId, tenantId);

    // Get artifact_uri from the run.completed event
    const [completedEvent] = await this.db.select()
        .from(schema.runEvents)
        .where(and(
            eq(schema.runEvents.runId, runId),
            eq(schema.runEvents.eventType, 'run.completed'),
        ))
        .limit(1);

    const payload = completedEvent?.payload as any;
    const artifactUri = payload?.payload?.artifact_uri;
    if (!artifactUri) throw new NotFoundException('No artifact for this run');

    const key = artifactUri.replace(`s3://${this.bucket}/`, '');
    const obj = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    const filename = key.split('/').pop() || 'download';
    const contentType = obj.ContentType || 'application/octet-stream';

    return { stream: obj.Body, filename, contentType };
}
```

### Dependency

Ensure `@aws-sdk/client-s3` is installed (it's already used by `slack.service.ts`, so it should be in `package.json`).

---

## Change 3 — Approval list and detail endpoints

The UI needs an approval inbox to show pending approvals and let reviewers inspect/resolve them.

### `src/approvals/approvals.controller.ts`

Add:

```typescript
import { Controller, Post, Get, Param, Body } from '@nestjs/common';

@Get()
listPending(@CurrentUser() user: JwtPayload) {
    return this.approvals.listPendingByTenant(user.tenantId);
}

@Get(':approvalId')
findOne(
    @CurrentUser() user: JwtPayload,
    @Param('approvalId') approvalId: string,
) {
    return this.approvals.findById(approvalId, user.tenantId);
}
```

### `src/approvals/approvals.service.ts`

Add:

```typescript
async listPendingByTenant(tenantId: string) {
    return this.db.select().from(schema.approvals)
        .where(and(
            eq(schema.approvals.tenantId, tenantId),
            eq(schema.approvals.status, 'pending'),
        ))
        .orderBy(schema.approvals.requestedAt);
}

async findById(approvalId: string, tenantId: string) {
    const [approval] = await this.db.select().from(schema.approvals)
        .where(and(
            eq(schema.approvals.id, approvalId),
            eq(schema.approvals.tenantId, tenantId),
        ));
    if (!approval) throw new NotFoundException(`Approval ${approvalId} not found`);
    return approval;
}
```

---

## Change 4 — CORS configuration

### `src/main.ts`

Add before `app.listen`:

```typescript
app.enableCors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    credentials: true,
});
```

Add `CORS_ORIGIN` to `.env.example`:

```env
# UI
CORS_ORIGIN=http://localhost:3000
```

---

## Verification

After applying all 4 changes:

```bash
npm run start:dev

# 1. Login
curl -X POST http://localhost:5000/v1/agent-panel/auth/login \
  -H "Content-Type: application/json" \
  -d '{"userId":"user_test","tenantId":"tenant_test"}'
# → get accessToken

# 2. List threads
curl http://localhost:5000/v1/agent-panel/threads \
  -H "Authorization: Bearer <token>"
# → array of threads

# 3. Create thread + send message
curl -X POST http://localhost:5000/v1/agent-panel/threads \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"title":"Test"}'
# → { id: "thread_..." }

curl -X POST http://localhost:5000/v1/agent-panel/threads/<threadId>/messages \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"message":"Analyze Tesla stock","agentProfile":"research-agent"}'
# → { runId: "run_...", status: "queued" }

# 4. Stream events
curl -N http://localhost:5000/v1/agent-panel/runs/<runId>/stream \
  -H "Authorization: Bearer <token>" \
  -H "Accept: text/event-stream"
# → SSE events

# 5. Download artifact (after PDF run)
curl -o report.pdf http://localhost:5000/v1/agent-panel/runs/<runId>/artifact \
  -H "Authorization: Bearer <token>"
# → PDF file

# 6. List pending approvals
curl http://localhost:5000/v1/agent-panel/approvals \
  -H "Authorization: Bearer <token>"
# → array of pending approvals

# 7. CORS preflight
curl -X OPTIONS http://localhost:5000/v1/agent-panel/threads \
  -H "Origin: http://localhost:3000" -v
# → Access-Control-Allow-Origin: http://localhost:3000
```

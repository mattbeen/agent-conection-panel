import { Injectable, Inject, NotFoundException, Logger } from '@nestjs/common';
import { eq, and, gt } from 'drizzle-orm';
import { ConfigService } from '@nestjs/config';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';
import { KafkaProducerService, TOPICS } from '../kafka/kafka.producer';
import { getTopics } from '../kafka/topic-routing';
import { EventEnvelope } from '../shared/events/envelope';
import { RunRequestedPayload } from '../shared/events/event-types';
import { assertTransition } from './run-state-machine';
import { MetricsService } from '../metrics/metrics.service';
import { ThreadsService } from '../threads/threads.service';

@Injectable()
export class RunsService {
  private readonly logger = new Logger(RunsService.name);
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly kafka: KafkaProducerService,
    private readonly metrics: MetricsService,
    private readonly threads: ThreadsService,
    private readonly config: ConfigService,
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

  async create(
    tenantId: string,
    userId: string,
    threadId: string,
    message: string,
    agentProfile: string,
    metadata?: Record<string, unknown>,
  ) {
    const runId = `run_${crypto.randomUUID()}`;
    const workspaceId = `ws_${threadId}`;
    const checkpointNs = 'default';

    await this.db.insert(schema.runs).values({
      id: runId,
      threadId,
      tenantId,
      userId,
      status: 'queued',
      agentProfile,
      workspaceId,
      checkpointNs,
      message,
    });

    const envelope: EventEnvelope<RunRequestedPayload> = {
      eventId: crypto.randomUUID(),
      eventType: 'run.requested',
      eventVersion: 1,
      occurredAt: new Date().toISOString(),
      tenantId,
      userId,
      threadId,
      runId,
      correlationId: crypto.randomUUID(),
      producer: 'node-control-plane',
      payload: {
        message,
        agentProfile,
        workspaceId,
        checkpointNs,
        requestedBy: userId,
        metadata,
      },
    };

    await this.kafka.publish(getTopics(agentProfile).requested, threadId, envelope);

    return { runId, threadId, status: 'queued' as const };
  }

  async createFromSlack(opts: {
    tenantId: string;
    userId: string;
    prompt: string;
    channelId: string;
    teamId: string;
    threadTs?: string;
    threadId?: string;
    slackUserId?: string;
    agentProfile?: string;
  }) {
    const threadId = opts.threadId ?? (
      await this.threads.findOrCreateForChannel(opts.tenantId, opts.userId, opts.channelId)
    ).id;

    const runId = `run_${crypto.randomUUID()}`;
    const workspaceId = `ws_${threadId}`;
    const agentProfile = opts.agentProfile ?? 'code-agent';

    await this.db.insert(schema.runs).values({
      id: runId,
      threadId,
      tenantId: opts.tenantId,
      userId: opts.userId,
      status: 'queued',
      agentProfile,
      workspaceId,
      checkpointNs: 'default',
      message: opts.prompt,
      source: 'slack',
      slackChannelId: opts.channelId,
      slackThreadTs: opts.threadTs,
      slackTeamId: opts.teamId,
      slackUserId: opts.slackUserId,
    });

    const envelope: EventEnvelope<RunRequestedPayload> = {
      eventId: crypto.randomUUID(),
      eventType: 'run.requested',
      eventVersion: 1,
      occurredAt: new Date().toISOString(),
      tenantId: opts.tenantId,
      userId: opts.userId,
      threadId,
      runId,
      correlationId: crypto.randomUUID(),
      producer: 'node-control-plane',
      payload: {
        message: opts.prompt,
        agentProfile,
        workspaceId,
        checkpointNs: 'default',
        requestedBy: opts.userId,
        metadata: { source: 'slack', channelId: opts.channelId, teamId: opts.teamId },
      },
    };

    await this.kafka.publish(getTopics(agentProfile).requested, threadId, envelope);

    return { runId, threadId, status: 'queued' as const };
  }

  async findById(runId: string, tenantId: string) {
    const [run] = await this.db
      .select()
      .from(schema.runs)
      .where(and(eq(schema.runs.id, runId), eq(schema.runs.tenantId, tenantId)));
    if (!run) throw new NotFoundException(`Run ${runId} not found`);
    return run;
  }

  async findEvents(runId: string, tenantId: string, afterSequence?: number) {
    await this.findById(runId, tenantId);

    const conditions = [eq(schema.runEvents.runId, runId)];
    if (afterSequence !== undefined) {
      conditions.push(gt(schema.runEvents.sequence, afterSequence));
    }

    return this.db
      .select()
      .from(schema.runEvents)
      .where(and(...conditions))
      .orderBy(schema.runEvents.sequence);
  }

  async transitionStatus(
    runId: string,
    from: string,
    to: string,
    extra?: {
      errorCode?: string;
      errorMessage?: string;
      completedAt?: string;
      startedAt?: string;
    },
  ) {
    assertTransition(from, to);

    const rows = await this.db
      .update(schema.runs)
      .set({
        status: to,
        updatedAt: new Date().toISOString(),
        ...extra,
      })
      .where(and(eq(schema.runs.id, runId), eq(schema.runs.status, from)))
      .returning();

    if (rows.length > 0) {
      this.metrics.runTransitions.inc({ from, to });
    }

    return rows.length;
  }

  async cancel(runId: string, tenantId: string, userId: string) {
    const run = await this.findById(runId, tenantId);

    if (run.status === 'queued') {
      await this.transitionStatus(runId, 'queued', 'cancelled');
      await this.cancelPendingApprovals(runId);
      return { status: 'cancelled' as const };
    }

    if (run.status === 'running' || run.status === 'waiting_approval') {
      await this.transitionStatus(runId, run.status, 'cancelling');
      await this.cancelPendingApprovals(runId);

      const envelope: EventEnvelope<{ reason: string; cancelledBy: string }> = {
        eventId: crypto.randomUUID(),
        eventType: 'run.cancel',
        eventVersion: 1,
        occurredAt: new Date().toISOString(),
        tenantId,
        userId,
        threadId: run.threadId,
        runId,
        correlationId: crypto.randomUUID(),
        producer: 'node-control-plane',
        payload: { reason: 'user_requested', cancelledBy: userId },
      };

      await this.kafka.publish(TOPICS.RUN_ADMIN, run.threadId, envelope);
      return { status: 'cancelling' as const };
    }

    return { status: run.status };
  }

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

    await this.kafka.publish(getTopics(parentRun.agentProfile).requested, parentRun.threadId, envelope);
    this.logger.log(`Spawned reflection run ${runId} for parent ${parentRun.id}`);
  }

  async getArtifactUris(runId: string, tenantId: string) {
    await this.findById(runId, tenantId);

    const [evt] = await this.db.select()
      .from(schema.runEvents)
      .where(and(
        eq(schema.runEvents.runId, runId),
        eq(schema.runEvents.eventType, 'run.completed'),
      ))
      .limit(1);

    const payload = (evt?.payload as any)?.payload ?? {};
    return {
      artifact_uri: payload.artifact_uri || null,
      artifact_uris: payload.artifact_uris || [],
    };
  }

  async getArtifact(runId: string, tenantId: string) {
    await this.findById(runId, tenantId);

    const [evt] = await this.db.select()
      .from(schema.runEvents)
      .where(and(
        eq(schema.runEvents.runId, runId),
        eq(schema.runEvents.eventType, 'run.completed'),
      ))
      .limit(1);

    const artifactUri = (evt?.payload as any)?.payload?.artifact_uri;
    if (!artifactUri) throw new NotFoundException('No artifact for this run');

    const key = artifactUri.replace(`s3://${this.bucket}/`, '').replace(/^\//, '');
    const obj = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    const filename = key.split('/').pop() || 'download';
    const contentType = obj.ContentType || 'application/octet-stream';

    return { stream: obj.Body, filename, contentType };
  }

  private async cancelPendingApprovals(runId: string) {
    await this.db.update(schema.approvals).set({
      status: 'cancelled',
      resolvedAt: new Date().toISOString(),
    }).where(and(
      eq(schema.approvals.runId, runId),
      eq(schema.approvals.status, 'pending'),
    ));
  }
}

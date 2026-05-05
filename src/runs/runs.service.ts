import {
  Injectable,
  Inject,
  NotFoundException,
  Logger,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { eq, and, gt, desc } from 'drizzle-orm';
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
    checkpointId?: string,
    checkpointNs?: string,
    metadata?: Record<string, unknown>,
  ) {
    const metadataWithPreferences = await this.enrichMetadataWithPreferences(
      tenantId,
      userId,
      metadata,
    );

    if (checkpointId) {
      await this.validateCheckpointAccess(tenantId, threadId, checkpointId);
      this.metrics.runStartedFromCheckpoint.inc();
    }

    const runId = `run_${crypto.randomUUID()}`;
    const workspaceId = `ws_${threadId}`;
    const effectiveCheckpointNs = checkpointNs ?? 'default';

    await this.db.insert(schema.runs).values({
      id: runId,
      threadId,
      tenantId,
      userId,
      status: 'queued',
      agentProfile,
      workspaceId,
      checkpointNs: effectiveCheckpointNs,
      checkpointId,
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
        checkpointNs: effectiveCheckpointNs,
        checkpointId,
        checkpoint_id: checkpointId,
        requestedBy: userId,
        metadata: metadataWithPreferences,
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
    const metadataWithPreferences = await this.enrichMetadataWithPreferences(
      opts.tenantId,
      opts.userId,
      { source: 'slack', channelId: opts.channelId, teamId: opts.teamId },
    );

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
        metadata: metadataWithPreferences,
      },
    };

    await this.kafka.publish(getTopics(agentProfile).requested, threadId, envelope);

    return { runId, threadId, status: 'queued' as const };
  }

  async redoFromCheckpoint(opts: {
    tenantId: string;
    requestedBy: string;
    runId: string;
    sourceCheckpointId: string;
    instruction?: string;
    branchMode?: 'branch' | 'reuse';
    agentProfile?: string;
    workspaceId?: string;
  }) {
    const sourceRun = await this.findById(opts.runId, opts.tenantId);
    await this.validateCheckpointAccess(sourceRun.tenantId, sourceRun.threadId, opts.sourceCheckpointId);
    const now = Date.now();
    const runId = `run_${crypto.randomUUID()}`;
    const branchMode = opts.branchMode ?? 'branch';
    const checkpointNs = branchMode === 'branch'
      ? `redo:${sourceRun.id}:${now}`
      : (sourceRun.checkpointNs ?? 'default');
    const workspaceId = opts.workspaceId ?? sourceRun.workspaceId ?? `ws_${sourceRun.threadId}`;
    const agentProfile = opts.agentProfile ?? sourceRun.agentProfile;
    const message = opts.instruction ?? sourceRun.message ?? '(redo)';

    await this.db.insert(schema.runs).values({
      id: runId,
      threadId: sourceRun.threadId,
      tenantId: sourceRun.tenantId,
      userId: opts.requestedBy,
      status: 'queued',
      agentProfile,
      workspaceId,
      checkpointNs,
      checkpointId: opts.sourceCheckpointId,
      redoOfRunId: sourceRun.id,
      redoSourceCheckpointId: opts.sourceCheckpointId,
      branchMode,
      message,
    });

    const envelope: EventEnvelope<RunRequestedPayload> = {
      eventId: crypto.randomUUID(),
      eventType: 'run.requested',
      eventVersion: 1,
      occurredAt: new Date().toISOString(),
      tenantId: sourceRun.tenantId,
      userId: opts.requestedBy,
      threadId: sourceRun.threadId,
      runId,
      correlationId: crypto.randomUUID(),
      producer: 'node-control-plane',
      payload: {
        message,
        agentProfile,
        workspaceId,
        checkpointNs,
        checkpointId: opts.sourceCheckpointId,
        checkpoint_id: opts.sourceCheckpointId,
        requestedBy: opts.requestedBy,
        metadata: {
          redoOfRunId: sourceRun.id,
          redoSourceCheckpointId: opts.sourceCheckpointId,
          branchMode,
        },
      },
    };

    await this.kafka.publish(getTopics(agentProfile).requested, sourceRun.threadId, envelope);
    this.metrics.runRedoTotal.inc();
    if (branchMode === 'branch') {
      this.metrics.runRedoBranchTotal.inc();
    }

    return {
      runId,
      threadId: sourceRun.threadId,
      status: 'queued' as const,
      linkage: {
        checkpointId: opts.sourceCheckpointId,
        redoOfRunId: sourceRun.id,
        redoSourceCheckpointId: opts.sourceCheckpointId,
        branchMode,
      },
    };
  }

  async listCheckpoints(runId: string, tenantId: string) {
    const run = await this.findById(runId, tenantId);
    const events = await this.db.select()
      .from(schema.runEvents)
      .where(eq(schema.runEvents.runId, runId))
      .orderBy(schema.runEvents.sequence);

    const seen = new Set<string>();
    const checkpoints: Array<{
      checkpoint_id: string;
      parent_checkpoint_id?: string;
      sequence?: number;
      event_type?: string;
      created_at?: string;
    }> = [];

    const pushCheckpoint = (checkpointId?: string, parentCheckpointId?: string, sequence?: number, eventType?: string, createdAt?: string) => {
      if (!checkpointId || seen.has(checkpointId)) return;
      seen.add(checkpointId);
      checkpoints.push({
        checkpoint_id: checkpointId,
        parent_checkpoint_id: parentCheckpointId,
        sequence,
        event_type: eventType,
        created_at: createdAt,
      });
    };

    pushCheckpoint(run.checkpointId ?? undefined, undefined, undefined, 'run.requested', run.createdAt);

    for (const evt of events) {
      const payload = (evt.payload ?? {}) as Record<string, unknown>;
      const nestedPayload = (payload['payload'] ?? payload) as Record<string, unknown>;
      const checkpointId = (nestedPayload['checkpoint_id'] ?? nestedPayload['checkpointId']) as string | undefined;
      const parentCheckpointId = (nestedPayload['parent_checkpoint_id'] ?? nestedPayload['parentCheckpointId']) as string | undefined;
      pushCheckpoint(checkpointId, parentCheckpointId, evt.sequence, evt.eventType, evt.createdAt);
    }

    return {
      run_id: runId,
      checkpoints,
    };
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

  private async validateCheckpointAccess(tenantId: string, threadId: string, checkpointId: string) {
    if (!checkpointId.trim()) {
      this.metrics.checkpointValidationFailed.inc({ code: 'CHECKPOINT_NOT_FOUND' });
      throw new BadRequestException({
        code: 'CHECKPOINT_NOT_FOUND',
        message: 'checkpoint_id is required',
      });
    }

    const [tenantOwnedCheckpoint] = await this.db.select({
      id: schema.runs.id,
      threadId: schema.runs.threadId,
    }).from(schema.runs).where(and(
      eq(schema.runs.tenantId, tenantId),
      eq(schema.runs.checkpointId, checkpointId),
    )).limit(1);

    if (tenantOwnedCheckpoint && tenantOwnedCheckpoint.threadId !== threadId) {
      this.metrics.checkpointValidationFailed.inc({ code: 'CHECKPOINT_SCOPE_MISMATCH' });
      throw new BadRequestException({
        code: 'CHECKPOINT_SCOPE_MISMATCH',
        message: 'checkpoint belongs to a different thread',
      });
    }

    if (tenantOwnedCheckpoint) {
      return;
    }

    const [crossTenantCheckpoint] = await this.db.select({
      id: schema.runs.id,
    }).from(schema.runs).where(eq(schema.runs.checkpointId, checkpointId)).limit(1);

    if (crossTenantCheckpoint) {
      this.metrics.checkpointValidationFailed.inc({ code: 'CHECKPOINT_FORBIDDEN' });
      throw new ForbiddenException({
        code: 'CHECKPOINT_FORBIDDEN',
        message: 'checkpoint is not accessible for this tenant',
      });
    }

    this.metrics.checkpointValidationFailed.inc({ code: 'CHECKPOINT_NOT_FOUND' });
    throw new NotFoundException({
      code: 'CHECKPOINT_NOT_FOUND',
      message: 'checkpoint not found',
    });
  }

  private async enrichMetadataWithPreferences(
    tenantId: string,
    userId: string,
    metadata?: Record<string, unknown>,
  ) {
    try {
      const preferences = await this.db.select({
        key: schema.userPreferences.key,
        value: schema.userPreferences.value,
        confidence: schema.userPreferences.confidence,
        status: schema.userPreferences.status,
      }).from(schema.userPreferences).where(and(
        eq(schema.userPreferences.tenantId, tenantId),
        eq(schema.userPreferences.userId, userId),
        eq(schema.userPreferences.status, 'active'),
      )).orderBy(desc(schema.userPreferences.updatedAt));

      this.metrics.preferencesLoadedPerRun.inc();

      if (preferences.length === 0) {
        return metadata;
      }

      return {
        ...metadata,
        userPreferences: preferences,
      };
    } catch (error) {
      this.logger.warn(
        `Failed to load user preferences for tenant=${tenantId} user=${userId}: ${(error as Error).message}`,
      );
      return metadata;
    }
  }
}

import { Injectable, Inject, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { eq, and, lte } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';
import { KafkaProducerService, TOPICS } from '../kafka/kafka.producer';
import { getTopics } from '../kafka/topic-routing';
import type { EventEnvelope } from '../shared/events/envelope';

@Injectable()
export class ApprovalsService {
  private readonly logger = new Logger(ApprovalsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly kafka: KafkaProducerService,
  ) {}

  async createFromWorkerEvent(event: EventEnvelope) {
    const p = event.payload as any;

    const [existing] = await this.db
      .select({ id: schema.approvals.id })
      .from(schema.approvals)
      .where(eq(schema.approvals.id, p.approvalId));
    if (existing) return null; // idempotent

    const [approval] = await this.db.insert(schema.approvals).values({
      id: p.approvalId ?? crypto.randomUUID(),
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
      expiresAt: p.expiresAt ? new Date(p.expiresAt).toISOString() : new Date(Date.now() + 30 * 60_000).toISOString(),
    }).onConflictDoNothing().returning();

    if (!approval) return null;

    await this.db.update(schema.runs).set({
      status: 'waiting_approval',
      waitingReason: `Approval required: ${p.actionType}`,
      lastApprovalId: approval.id,
      updatedAt: new Date().toISOString(),
    }).where(eq(schema.runs.id, event.runId));

    return approval;
  }

  async resolve(
    approvalId: string,
    tenantId: string,
    userId: string,
    decision: 'approved' | 'rejected',
    feedback?: string,
  ) {
    const [approval] = await this.db
      .select()
      .from(schema.approvals)
      .where(and(eq(schema.approvals.id, approvalId), eq(schema.approvals.tenantId, tenantId)));

    if (!approval) throw new NotFoundException(`Approval ${approvalId} not found`);
    if (approval.status !== 'pending') throw new BadRequestException('Approval already resolved');

    const now = new Date().toISOString();
    const [updated] = await this.db
      .update(schema.approvals)
      .set({ status: decision, resolvedAt: now, resolvedBy: userId, feedback: feedback ?? null })
      .where(and(eq(schema.approvals.id, approvalId), eq(schema.approvals.status, 'pending')))
      .returning();

    if (!updated) return approval;

    // Update run status based on decision
    if (decision === 'approved') {
      await this.db.update(schema.runs).set({
        status: 'queued', waitingReason: null, updatedAt: now,
      }).where(eq(schema.runs.id, updated.runId));
    } else {
      await this.db.update(schema.runs).set({
        status: 'failed',
        errorCode: 'APPROVAL_REJECTED',
        errorMessage: feedback ?? 'Approval rejected',
        updatedAt: now,
      }).where(eq(schema.runs.id, updated.runId));
    }

    // Publish approval.resolved to Kafka
    const [run] = await this.db
      .select({ threadId: schema.runs.threadId, agentProfile: schema.runs.agentProfile })
      .from(schema.runs)
      .where(eq(schema.runs.id, updated.runId));

    await this.kafka.publish(getTopics(run.agentProfile).approvals, run.threadId, {
      eventId: crypto.randomUUID(),
      eventType: 'approval.resolved',
      eventVersion: 1,
      occurredAt: now,
      tenantId,
      userId,
      threadId: run.threadId,
      runId: updated.runId,
      correlationId: crypto.randomUUID(),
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

  async findByRunId(runId: string, tenantId: string) {
    const [run] = await this.db
      .select({ id: schema.runs.id })
      .from(schema.runs)
      .where(and(eq(schema.runs.id, runId), eq(schema.runs.tenantId, tenantId)));
    if (!run) throw new NotFoundException(`Run ${runId} not found`);

    return this.db.select().from(schema.approvals).where(eq(schema.approvals.runId, runId));
  }

  async expirePendingApprovals(): Promise<number> {
    const now = new Date().toISOString();
    const expired = await this.db.update(schema.approvals).set({
      status: 'expired',
      resolvedAt: now,
    }).where(and(
      eq(schema.approvals.status, 'pending'),
      lte(schema.approvals.expiresAt, now),
    )).returning();

    for (const a of expired) {
      await this.db.update(schema.runs).set({
        status: 'failed',
        errorCode: 'APPROVAL_EXPIRED',
        errorMessage: 'Approval expired without review.',
        updatedAt: now,
      }).where(eq(schema.runs.id, a.runId));

      const [run] = await this.db
        .select({ agentProfile: schema.runs.agentProfile })
        .from(schema.runs)
        .where(eq(schema.runs.id, a.runId));

      await this.kafka.publish(getTopics(run?.agentProfile ?? 'research-agent').approvals, a.threadId, {
        eventId: crypto.randomUUID(),
        eventType: 'approval.resolved',
        eventVersion: 1,
        occurredAt: now,
        tenantId: a.tenantId,
        userId: 'system',
        threadId: a.threadId,
        runId: a.runId,
        correlationId: crypto.randomUUID(),
        producer: 'node-control-plane',
        payload: {
          approvalId: a.id,
          decision: 'expired',
          reviewedByUserId: 'system',
          feedback: 'Approval expired without review.',
          resolvedAt: now,
        },
      });
    }

    return expired.length;
  }

  async cancelPendingForRun(runId: string) {
    const now = new Date().toISOString();
    await this.db.update(schema.approvals).set({
      status: 'cancelled',
      resolvedAt: now,
    }).where(and(
      eq(schema.approvals.runId, runId),
      eq(schema.approvals.status, 'pending'),
    ));
  }
}

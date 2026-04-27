import { Injectable, Inject, ForbiddenException, HttpException } from '@nestjs/common';
import { eq, and, sql, inArray } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';

@Injectable()
export class QuotasService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async checkAndDeduct(tenantId: string): Promise<void> {
    // a. Get quota row
    const [quota] = await this.db
      .select()
      .from(schema.quotas)
      .where(eq(schema.quotas.tenantId, tenantId));
    if (!quota) throw new ForbiddenException('No quota configured');

    // b. Check credit balance
    if (quota.creditBalance < 10) {
      throw new HttpException('Credit quota exceeded', 429);
    }

    // c. Check concurrent runs
    const [{ count }] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.runs)
      .where(
        and(
          eq(schema.runs.tenantId, tenantId),
          inArray(schema.runs.status, ['queued', 'running', 'waiting_approval']),
        ),
      );
    if (count >= quota.maxConcurrent) {
      throw new HttpException('Concurrent run limit reached', 429);
    }

    // d. Check run limit for current period
    const period = this.currentPeriod();
    const [usage] = await this.db
      .select()
      .from(schema.tenantUsage)
      .where(
        and(
          eq(schema.tenantUsage.tenantId, tenantId),
          eq(schema.tenantUsage.period, period),
        ),
      );
    if (usage && usage.runsStarted >= quota.runLimit) {
      throw new HttpException('Run limit reached', 429);
    }

    // e. Atomically deduct 10 credits
    const result = await this.db
      .update(schema.quotas)
      .set({
        creditBalance: sql`${schema.quotas.creditBalance} - 10`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(schema.quotas.tenantId, tenantId),
          sql`${schema.quotas.creditBalance} >= 10`,
        ),
      );
    if (result.rowCount === 0) {
      throw new HttpException('Credit quota exceeded', 429);
    }

    // f. Upsert tenant_usage: increment runs_started
    await this.db
      .insert(schema.tenantUsage)
      .values({
        id: crypto.randomUUID(),
        tenantId,
        period,
        runsStarted: 1,
        tokensConsumed: 0,
        creditsConsumed: 0,
        approvalsCreated: 0,
      })
      .onConflictDoUpdate({
        target: [schema.tenantUsage.tenantId, schema.tenantUsage.period],
        set: {
          runsStarted: sql`tenant_usage.runs_started + 1`,
          updatedAt: sql`now()`,
        },
      });
  }

  async recordTokenUsage(
    tenantId: string,
    inputTokens: number,
    outputTokens: number,
  ): Promise<void> {
    const tokenCredits = Math.ceil((inputTokens + outputTokens) / 1000);
    const period = this.currentPeriod();

    // Deduct credits (allow going negative)
    await this.db
      .update(schema.quotas)
      .set({
        creditBalance: sql`${schema.quotas.creditBalance} - ${tokenCredits}`,
        updatedAt: sql`now()`,
      })
      .where(eq(schema.quotas.tenantId, tenantId));

    // Update tenant_usage
    await this.db
      .insert(schema.tenantUsage)
      .values({
        id: crypto.randomUUID(),
        tenantId,
        period,
        runsStarted: 0,
        tokensConsumed: inputTokens + outputTokens,
        creditsConsumed: tokenCredits,
        approvalsCreated: 0,
      })
      .onConflictDoUpdate({
        target: [schema.tenantUsage.tenantId, schema.tenantUsage.period],
        set: {
          tokensConsumed: sql`tenant_usage.tokens_consumed + ${inputTokens + outputTokens}`,
          creditsConsumed: sql`tenant_usage.credits_consumed + ${tokenCredits}`,
          updatedAt: sql`now()`,
        },
      });
  }

  async checkApprovalQuota(
    tenantId: string,
  ): Promise<{ allowed: boolean; warning?: string }> {
    const [quota] = await this.db
      .select()
      .from(schema.quotas)
      .where(eq(schema.quotas.tenantId, tenantId));
    if (!quota) throw new ForbiddenException('No quota configured');

    const period = this.currentPeriod();
    const [usage] = await this.db
      .select()
      .from(schema.tenantUsage)
      .where(
        and(
          eq(schema.tenantUsage.tenantId, tenantId),
          eq(schema.tenantUsage.period, period),
        ),
      );

    const used = usage?.approvalsCreated ?? 0;
    if (used >= quota.approvalLimit) {
      return { allowed: false, warning: 'Approval limit reached' };
    }
    if (used >= quota.approvalLimit * 0.8) {
      return { allowed: true, warning: 'Approaching approval limit' };
    }
    return { allowed: true };
  }

  private currentPeriod(): string {
    return new Date().toISOString().slice(0, 7);
  }
}

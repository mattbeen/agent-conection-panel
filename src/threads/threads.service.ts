import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';

@Injectable()
export class ThreadsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async create(tenantId: string, userId: string, title?: string) {
    const id = `thread_${crypto.randomUUID()}`;
    const [thread] = await this.db
      .insert(schema.threads)
      .values({ id, tenantId, userId, title })
      .returning();
    return thread;
  }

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

  async updateTitle(threadId: string, tenantId: string, title: string) {
    const [updated] = await this.db.update(schema.threads)
      .set({ title, updatedAt: new Date().toISOString() })
      .where(and(eq(schema.threads.id, threadId), eq(schema.threads.tenantId, tenantId)))
      .returning();
    if (!updated) throw new NotFoundException(`Thread ${threadId} not found`);
    return updated;
  }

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

    const messages: any[] = [];

    for (const run of runs) {
      if (run.message) {
        messages.push({
          role: 'user',
          content: run.message,
          runId: run.id,
          createdAt: run.createdAt,
        });
      }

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
          content: payload?.artifact_uri ? '✅ Your report is ready.' : (payload?.synthesis || 'Run completed.'),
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
      } else if (['queued', 'running', 'waiting_approval', 'cancelling'].includes(run.status)) {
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

  async archive(threadId: string, tenantId: string) {
    const [updated] = await this.db.update(schema.threads)
      .set({ status: 'archived', updatedAt: new Date().toISOString() })
      .where(and(eq(schema.threads.id, threadId), eq(schema.threads.tenantId, tenantId)))
      .returning();
    if (!updated) throw new NotFoundException(`Thread ${threadId} not found`);
    return updated;
  }

  async findOrCreateForChannel(tenantId: string, userId: string, channelId: string) {
    const title = `slack_channel_${channelId}`;
    const [existing] = await this.db
      .select()
      .from(schema.threads)
      .where(
        and(
          eq(schema.threads.tenantId, tenantId),
          eq(schema.threads.title, title),
          eq(schema.threads.status, 'active'),
        ),
      );
    if (existing) return existing;
    return this.create(tenantId, userId, title);
  }

  async findById(threadId: string, tenantId: string) {
    const [thread] = await this.db
      .select()
      .from(schema.threads)
      .where(and(eq(schema.threads.id, threadId), eq(schema.threads.tenantId, tenantId)));
    if (!thread) throw new NotFoundException(`Thread ${threadId} not found`);
    return thread;
  }
}

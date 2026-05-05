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

  async getUserPreferences(tenantId: string, userId: string) {
    return this.db.select().from(schema.userPreferences)
      .where(and(
        eq(schema.userPreferences.tenantId, tenantId),
        eq(schema.userPreferences.userId, userId),
      ))
      .orderBy(desc(schema.userPreferences.updatedAt));
  }
}

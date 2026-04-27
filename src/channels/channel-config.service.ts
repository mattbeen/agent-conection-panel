import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { eq, and } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';

@Injectable()
export class ChannelConfigService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async listByTenant(tenantId: string) {
    return this.db.select().from(schema.channelConfigs)
      .where(eq(schema.channelConfigs.tenantId, tenantId));
  }

  async getById(id: string) {
    const [config] = await this.db.select().from(schema.channelConfigs)
      .where(eq(schema.channelConfigs.id, id));
    if (!config) throw new NotFoundException(`Channel config ${id} not found`);
    return config;
  }

  async getSlackConfigByTeamId(teamId: string) {
    const [installation] = await this.db
      .select({ channelConfigId: schema.slackInstallations.channelConfigId })
      .from(schema.slackInstallations)
      .where(eq(schema.slackInstallations.teamId, teamId));
    if (!installation?.channelConfigId) return null;
    return this.getById(installation.channelConfigId);
  }

  async create(tenantId: string, channelType: string, name: string,
    credentials: Record<string, unknown>, settings?: Record<string, unknown>) {
    const [config] = await this.db.insert(schema.channelConfigs).values({
      id: crypto.randomUUID(),
      tenantId,
      channelType,
      name,
      credentials,
      settings: settings || {},
    }).returning();
    return config;
  }

  async update(id: string, tenantId: string,
    updates: { name?: string; credentials?: Record<string, unknown>;
      settings?: Record<string, unknown>; enabled?: boolean }) {
    const [config] = await this.db.update(schema.channelConfigs)
      .set({ ...updates, updatedAt: new Date().toISOString() })
      .where(and(eq(schema.channelConfigs.id, id), eq(schema.channelConfigs.tenantId, tenantId)))
      .returning();
    if (!config) throw new NotFoundException(`Channel config ${id} not found`);
    return config;
  }

  async remove(id: string, tenantId: string) {
    const [deleted] = await this.db.delete(schema.channelConfigs)
      .where(and(eq(schema.channelConfigs.id, id), eq(schema.channelConfigs.tenantId, tenantId)))
      .returning();
    if (!deleted) throw new NotFoundException(`Channel config ${id} not found`);
    return deleted;
  }
}

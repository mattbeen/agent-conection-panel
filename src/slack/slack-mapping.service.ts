import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { eq, and } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';

@Injectable()
export class SlackMappingService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async getTenantForTeam(teamId: string): Promise<string> {
    const [row] = await this.db
      .select({ tenantId: schema.slackInstallations.tenantId })
      .from(schema.slackInstallations)
      .where(eq(schema.slackInstallations.teamId, teamId));
    if (!row) throw new NotFoundException(`No installation for team ${teamId}`);
    return row.tenantId;
  }

  async getOrCreateUser(teamId: string, slackUserId: string): Promise<string> {
    const [existing] = await this.db
      .select({ userId: schema.slackUsers.userId })
      .from(schema.slackUsers)
      .where(
        and(
          eq(schema.slackUsers.teamId, teamId),
          eq(schema.slackUsers.slackUserId, slackUserId),
        ),
      );
    if (existing) return existing.userId;

    const userId = `slack_${slackUserId}`;
    await this.db.insert(schema.slackUsers).values({
      id: crypto.randomUUID(),
      teamId,
      slackUserId,
      userId,
    });
    return userId;
  }

  async getOrCreateThread(opts: {
    tenantId: string;
    userId: string;
    teamId: string;
    channelId: string;
    threadTs: string | null;
    messageTs: string;
  }): Promise<string> {
    const lookupTs = opts.threadTs ?? opts.messageTs;

    const [existing] = await this.db
      .select({ id: schema.threads.id })
      .from(schema.threads)
      .where(
        and(
          eq(schema.threads.slackTeamId, opts.teamId),
          eq(schema.threads.slackChannelId, opts.channelId),
          eq(schema.threads.slackThreadTs, lookupTs),
        ),
      );
    if (existing) return existing.id;

    const id = `thread_${crypto.randomUUID()}`;
    await this.db.insert(schema.threads).values({
      id,
      tenantId: opts.tenantId,
      userId: opts.userId,
      slackTeamId: opts.teamId,
      slackChannelId: opts.channelId,
      slackThreadTs: lookupTs,
    });
    return id;
  }
}

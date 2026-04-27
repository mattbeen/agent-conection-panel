import { Injectable, Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';

@Injectable()
export class SlackInstallationService {
  private readonly logger = new Logger(SlackInstallationService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;

  constructor(
    private readonly config: ConfigService,
    @Inject(DB) private readonly db: Db,
  ) {
    this.clientId = this.config.getOrThrow('SLACK_CLIENT_ID');
    this.clientSecret = this.config.getOrThrow('SLACK_CLIENT_SECRET');
    this.redirectUri = this.config.getOrThrow('SLACK_REDIRECT_URI');
  }

  async handleOAuthCallback(code: string, tenantId: string) {
    const params = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code,
      redirect_uri: this.redirectUri,
    });

    const res = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const data = (await res.json()) as any;

    if (!data.ok) {
      this.logger.error('OAuth failed', data.error);
      throw new Error(`Slack OAuth failed: ${data.error}`);
    }

    const expiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();
    const now = new Date().toISOString();

    await this.db
      .insert(schema.slackInstallations)
      .values({
        id: crypto.randomUUID(),
        teamId: data.team.id,
        tenantId,
        botUserId: data.bot_user_id,
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt,
      })
      .onConflictDoUpdate({
        target: schema.slackInstallations.teamId,
        set: {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          botUserId: data.bot_user_id,
          expiresAt,
          updatedAt: now,
        },
      });

    return { teamId: data.team.id, botUserId: data.bot_user_id };
  }

  async getBotToken(tenantId: string): Promise<string> {
    const [installation] = await this.db
      .select()
      .from(schema.slackInstallations)
      .where(eq(schema.slackInstallations.tenantId, tenantId));

    if (!installation) throw new Error(`No Slack installation for tenant ${tenantId}`);

    const expiresAt = new Date(installation.expiresAt).getTime();
    if (expiresAt - Date.now() < 30 * 60 * 1000) {
      return this.refreshToken(installation);
    }

    return installation.accessToken;
  }

  async getBotTokenForTeam(teamId: string): Promise<string> {
    const [installation] = await this.db
      .select()
      .from(schema.slackInstallations)
      .where(eq(schema.slackInstallations.teamId, teamId));

    if (!installation) throw new Error(`No Slack installation for team ${teamId}`);

    const expiresAt = new Date(installation.expiresAt).getTime();
    if (expiresAt - Date.now() < 30 * 60 * 1000) {
      return this.refreshToken(installation);
    }

    return installation.accessToken;
  }

  private async refreshToken(
    installation: typeof schema.slackInstallations.$inferSelect,
  ): Promise<string> {
    const params = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: installation.refreshToken,
    });

    const res = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const data = (await res.json()) as any;

    if (!data.ok) {
      this.logger.error('Token refresh failed', data.error);
      throw new Error(`Slack token refresh failed: ${data.error}`);
    }

    const expiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();

    await this.db
      .update(schema.slackInstallations)
      .set({
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.slackInstallations.id, installation.id));

    this.logger.log(`Refreshed token for team ${installation.teamId}`);
    return data.access_token;
  }
}

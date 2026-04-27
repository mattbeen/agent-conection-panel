import { Injectable, Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';
import { ChannelConfigService } from '../channels/channel-config.service';

@Injectable()
export class SlackInstallationService {
  private readonly logger = new Logger(SlackInstallationService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly channelConfigs: ChannelConfigService,
    @Inject(DB) private readonly db: Db,
  ) {}

  private async getCredentials(channelConfigId: string | null) {
    if (channelConfigId) {
      const cfg = await this.channelConfigs.getById(channelConfigId);
      return cfg.credentials as { clientId: string; clientSecret: string; signingSecret: string; redirectUri: string };
    }
    // Fallback to env vars for backward compatibility
    return {
      clientId: this.config.getOrThrow('SLACK_CLIENT_ID'),
      clientSecret: this.config.getOrThrow('SLACK_CLIENT_SECRET'),
      signingSecret: this.config.getOrThrow('SLACK_SIGNING_SECRET'),
      redirectUri: this.config.getOrThrow('SLACK_REDIRECT_URI'),
    };
  }

  async handleOAuthCallback(code: string, tenantId: string, channelConfigId?: string) {
    const creds = await this.getCredentials(channelConfigId ?? null);

    const params = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code,
      redirect_uri: creds.redirectUri,
    });

    const res = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const data = await res.json() as any;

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
        channelConfigId: channelConfigId ?? null,
      })
      .onConflictDoUpdate({
        target: schema.slackInstallations.teamId,
        set: {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          botUserId: data.bot_user_id,
          expiresAt,
          channelConfigId: channelConfigId ?? null,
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

  private async refreshToken(installation: typeof schema.slackInstallations.$inferSelect): Promise<string> {
    const creds = await this.getCredentials(installation.channelConfigId);

    const params = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: installation.refreshToken,
    });

    const res = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const data = await res.json() as any;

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

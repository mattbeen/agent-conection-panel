import { Injectable, Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WebClient } from '@slack/web-api';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { eq } from 'drizzle-orm';
import { SlackInstallationService } from './slack-installation.service';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';

@Injectable()
export class SlackService {
  private readonly logger = new Logger(SlackService.name);
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(
    private readonly installation: SlackInstallationService,
    private readonly config: ConfigService,
    @Inject(DB) private readonly db: Db,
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

  private async getClient(teamId: string): Promise<WebClient> {
    const token = await this.installation.getBotTokenForTeam(teamId);
    return new WebClient(token);
  }

  async reply(run: {
    threadId: string;
    slackTeamId: string | null;
    slackChannelId: string | null;
    slackThreadTs: string | null;
    slackUserId: string | null;
  }, text: string) {
    if (!run.slackTeamId) return;

    const threadTs = run.slackThreadTs && /^\d+\.\d+$/.test(run.slackThreadTs)
      ? run.slackThreadTs
      : undefined;

    const isChannel = run.slackChannelId?.startsWith('C') || run.slackChannelId?.startsWith('G');

    if (isChannel && run.slackChannelId) {
      await this.postMessage(run.slackTeamId, run.slackChannelId, text, threadTs);
    } else if (run.slackUserId) {
      await this.sendDm(run.slackTeamId, run.slackUserId, text);
    }
  }

  async ack(run: {
    slackTeamId: string | null;
    slackChannelId: string | null;
    slackThreadTs: string | null;
    slackUserId: string | null;
  }, prompt: string) {
    if (!run.slackTeamId) return;
    await this.reply(
      { ...run, threadId: '' },
      `:hourglass_flowing_sand: Working on: _${prompt.slice(0, 100)}${prompt.length > 100 ? '...' : ''}_`,
    );
  }

  async postMessage(teamId: string, channelId: string, text: string, threadTs?: string) {
    try {
      const client = await this.getClient(teamId);
      await client.chat.postMessage({ channel: channelId, text, thread_ts: threadTs });
    } catch (err: any) {
      if (err?.data?.error === 'ratelimited') {
        const retryAfter = Number(err.headers?.['retry-after'] ?? 1);
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        return this.postMessage(teamId, channelId, text, threadTs);
      }
      this.logger.error(`Failed to post to Slack: ${err.message}`);
    }
  }

  async sendDm(teamId: string, slackUserId: string, text: string) {
    try {
      const client = await this.getClient(teamId);
      const openRes = await client.conversations.open({ users: slackUserId });
      const dmChannelId = openRes.channel?.id;
      if (!dmChannelId) return;

      await client.chat.postMessage({ channel: dmChannelId, text });
    } catch (err: any) {
      this.logger.error(`Failed to DM Slack user: ${err.message}`);
    }
  }

  async uploadArtifact(run: {
    slackTeamId: string | null;
    slackChannelId: string | null;
    slackThreadTs: string | null;
    slackUserId: string | null;
  }, artifactUri: string) {
    if (!run.slackTeamId) return;

    try {
      // Download from MinIO/S3
      const key = artifactUri.replace(`s3://${this.bucket}/`, '').replace(/^\//, '');
      const obj = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      const body = await obj.Body?.transformToByteArray();
      if (!body) {
        this.logger.warn(`Empty artifact: ${artifactUri}`);
        return;
      }

      const filename = key.split('/').pop() || 'report';
      const client = await this.getClient(run.slackTeamId);

      // Determine target channel
      const isChannel = run.slackChannelId?.startsWith('C') || run.slackChannelId?.startsWith('G');
      let channelId: string;

      if (isChannel && run.slackChannelId) {
        channelId = run.slackChannelId;
      } else if (run.slackUserId) {
        const openRes = await client.conversations.open({ users: run.slackUserId });
        channelId = openRes.channel?.id ?? '';
      } else {
        return;
      }

      if (!channelId) return;

      const uploadArgs: any = {
        channel_id: channelId,
        file: Buffer.from(body),
        filename,
        title: filename,
      };
      if (run.slackThreadTs && /^\d+\.\d+$/.test(run.slackThreadTs)) {
        uploadArgs.thread_ts = run.slackThreadTs;
      }

      await client.filesUploadV2(uploadArgs);

      this.logger.log(`Uploaded artifact ${filename} to Slack`);
    } catch (err: any) {
      this.logger.error(`Failed to upload artifact to Slack: ${err.message}`);
    }
  }

  async postRunCompleted(
    run: { threadId: string; slackTeamId: string | null; slackChannelId: string | null; slackThreadTs: string | null; slackUserId: string | null },
    payload: any,
  ) {
    if (payload.artifact_uri) {
      await this.reply(run, '✅ Your report is ready.');
      await this.uploadArtifact(run, payload.artifact_uri);
    } else {
      let text = payload.synthesis || 'Run completed.';
      if (payload.sources?.length) {
        text += '\n\n*Sources:*\n';
        for (const s of payload.sources) {
          text += `• <${s.url}|${s.title}>\n`;
        }
      }
      await this.reply(run, text);
    }

    if (payload.artifact_uris?.length) {
      for (const uri of payload.artifact_uris) {
        await this.uploadArtifact(run, uri);
      }
    }
  }

  async postRunFailed(
    run: { threadId: string; slackTeamId: string | null; slackChannelId: string | null; slackThreadTs: string | null; slackUserId: string | null },
    payload: any,
  ) {
    const text = `:warning: Run failed: ${payload.message || payload.errorCode || 'Unknown error'}`;
    await this.reply(run, text);
  }
}

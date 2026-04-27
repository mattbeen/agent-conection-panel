import { Injectable, Logger } from '@nestjs/common';
import { SlackMappingService } from './slack-mapping.service';
import { SlackService } from './slack.service';
import { RunsService } from '../runs/runs.service';
import type {
  SlackEventEnvelope,
  SlackAppMentionEvent,
  SlackMessageEvent,
} from './dto/slack-events.dto';

@Injectable()
export class SlackEventsService {
  private readonly logger = new Logger(SlackEventsService.name);

  constructor(
    private readonly mapping: SlackMappingService,
    private readonly runs: RunsService,
    private readonly slack: SlackService,
  ) {}

  async handle(body: SlackEventEnvelope) {
    if (body.type === 'url_verification') {
      return { challenge: body.challenge };
    }

    if (body.type !== 'event_callback' || !body.event) {
      return { ok: true };
    }

    const event = body.event;

    if (event.type === 'app_mention') {
      await this.handleMention(body.team_id!, event as SlackAppMentionEvent);
    } else if (event.type === 'message') {
      await this.handleDM(body.team_id!, event as SlackMessageEvent);
    }

    return { ok: true };
  }

  private async handleMention(teamId: string, event: SlackAppMentionEvent) {
    const prompt = event.text.replace(/<@[^>]+>\s*/g, '').trim();
    if (!prompt) return;
    await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? null, event.ts, prompt);
  }

  private async handleDM(teamId: string, event: SlackMessageEvent) {
    if (event.bot_id || !event.text) return;
    await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? null, event.ts, event.text);
  }

  private async createRun(
    teamId: string,
    slackUserId: string,
    channelId: string,
    threadTs: string | null,
    messageTs: string,
    prompt: string,
  ) {
    try {
      const tenantId = await this.mapping.getTenantForTeam(teamId);
      const userId = await this.mapping.getOrCreateUser(teamId, slackUserId);
      const threadId = await this.mapping.getOrCreateThread({
        tenantId,
        userId,
        teamId,
        channelId,
        threadTs,
        messageTs,
      });

      await this.slack.ack(
        { slackTeamId: teamId, slackChannelId: channelId, slackThreadTs: threadTs, slackUserId },
        prompt,
      );

      await this.runs.createFromSlack({
        tenantId,
        userId,
        prompt,
        channelId,
        teamId,
        threadTs: threadTs ?? undefined,
        threadId,
        slackUserId,
      });
    } catch (err) {
      this.logger.error(`Failed to create run from Slack event: ${(err as Error).message}`);
    }
  }
}

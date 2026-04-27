import {
  Controller,
  Post,
  Get,
  Req,
  Res,
  Query,
  UseGuards,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/public.decorator';
import { SlackSignatureGuard } from './slack-signature.guard';
import { SlackMappingService } from './slack-mapping.service';
import { SlackInstallationService } from './slack-installation.service';
import { SlackEventsService } from './slack-events.service';
import { RunsService } from '../runs/runs.service';

@Controller('slack')
export class SlackController {
  private readonly logger = new Logger(SlackController.name);

  constructor(
    private readonly mapping: SlackMappingService,
    private readonly installation: SlackInstallationService,
    private readonly events: SlackEventsService,
    private readonly runs: RunsService,
  ) {}

  @Public()
  @UseGuards(SlackSignatureGuard)
  @Post('commands')
  async handleCommand(@Req() req: Request, @Res() res: Response) {
    const body = req.body;
    const teamId: string = body.team_id;
    const slackUserId: string = body.user_id;
    const channelId: string = body.channel_id;
    const text: string = body.text || '';

    if (!text.trim()) {
      return res.json({ response_type: 'ephemeral', text: 'Please provide a prompt.' });
    }

    try {
      const tenantId = await this.mapping.getTenantForTeam(teamId);
      const userId = await this.mapping.getOrCreateUser(teamId, slackUserId);

      const run = await this.runs.createFromSlack({
        tenantId,
        userId,
        prompt: text,
        channelId,
        teamId,
        slackUserId,
      });

      this.logger.log(`Slack run created: ${run.runId} for team=${teamId} channel=${channelId}`);
      return res.json({
        response_type: 'ephemeral',
        text: `Got it, starting a run for: ${text}`,
      });
    } catch (err) {
      this.logger.error('Slash command failed', err);
      return res.json({
        response_type: 'ephemeral',
        text: 'Something went wrong. Please try again.',
      });
    }
  }

  @Public()
  @UseGuards(SlackSignatureGuard)
  @Post('events')
  async handleEvent(@Req() req: Request, @Res() res: Response) {
    const result = await this.events.handle(req.body);
    return res.json(result);
  }

  @Public()
  @Get('oauth/callback')
  async handleOAuth(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    try {
      // state format: "tenantId:channelConfigId" or just "tenantId"
      const [tenantId, channelConfigId] = (state || 'tenant_dev').split(':');
      const result = await this.installation.handleOAuthCallback(code, tenantId, channelConfigId);
      this.logger.log(`Slack installed for team=${result.teamId}`);
      return res.send('Slack app installed successfully! You can close this window.');
    } catch (err) {
      this.logger.error('OAuth callback failed', err);
      return res.status(500).send('Installation failed. Please try again.');
    }
  }
}

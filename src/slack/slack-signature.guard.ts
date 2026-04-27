import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import { ChannelConfigService } from '../channels/channel-config.service';

@Injectable()
export class SlackSignatureGuard implements CanActivate {
  private readonly fallbackSecret: string | undefined;

  constructor(
    private readonly config: ConfigService,
    private readonly channelConfigs: ChannelConfigService,
  ) {
    this.fallbackSecret = this.config.get('SLACK_SIGNING_SECRET');
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const timestamp = req.headers['x-slack-request-timestamp'];
    const signature = req.headers['x-slack-signature'];

    if (!timestamp || !signature) throw new UnauthorizedException('Missing Slack headers');
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
      throw new UnauthorizedException('Request too old');
    }

    const rawBody = req.rawBody?.toString();
    if (!rawBody) throw new UnauthorizedException('Missing raw body');

    // Resolve signing secret: try DB lookup by team_id, fall back to env
    let signingSecret = this.fallbackSecret;

    const teamId = this.extractTeamId(rawBody);
    if (teamId) {
      const cfg = await this.channelConfigs.getSlackConfigByTeamId(teamId);
      if (cfg) {
        signingSecret = (cfg.credentials as any).signingSecret;
      }
    }

    if (!signingSecret) throw new UnauthorizedException('No signing secret configured');

    const baseString = `v0:${timestamp}:${rawBody}`;
    const hmac = createHmac('sha256', signingSecret).update(baseString).digest('hex');
    const computed = `v0=${hmac}`;

    const a = Buffer.from(computed);
    const b = Buffer.from(signature as string);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid signature');
    }

    return true;
  }

  private extractTeamId(rawBody: string): string | undefined {
    try {
      const body = JSON.parse(rawBody);
      return body.team_id || body.event?.team;
    } catch {
      const params = new URLSearchParams(rawBody);
      return params.get('team_id') || undefined;
    }
  }
}

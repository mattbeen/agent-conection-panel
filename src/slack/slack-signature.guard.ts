import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';

@Injectable()
export class SlackSignatureGuard implements CanActivate {
  private readonly signingSecret: string;

  constructor(config: ConfigService) {
    this.signingSecret = config.getOrThrow('SLACK_SIGNING_SECRET');
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const timestamp = req.headers['x-slack-request-timestamp'];
    const signature = req.headers['x-slack-signature'];

    if (!timestamp || !signature)
      throw new UnauthorizedException('Missing Slack headers');

    // Reject if older than 5 minutes
    if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
      throw new UnauthorizedException('Request too old');
    }

    const rawBody = req.rawBody;
    if (!rawBody) throw new UnauthorizedException('Missing raw body');

    const baseString = `v0:${timestamp}:${rawBody}`;
    const hmac = createHmac('sha256', this.signingSecret)
      .update(baseString)
      .digest('hex');
    const computed = `v0=${hmac}`;

    const a = Buffer.from(computed);
    const b = Buffer.from(signature as string);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid signature');
    }

    return true;
  }
}

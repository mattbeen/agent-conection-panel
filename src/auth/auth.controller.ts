import {
  Controller,
  Post,
  Body,
  UnauthorizedException,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import * as fs from 'fs';
import { z } from 'zod';
import { eq, and } from 'drizzle-orm';
import { Public } from './public.decorator';
import { ZodPipe } from '../shared/validation/zod-pipe';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';

const loginSchema = z.object({
  userId: z.string().min(1),
  tenantId: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

@Controller('auth')
export class AuthController {
  private readonly privateKey: string;
  private readonly algorithm: jwt.Algorithm;
  private readonly accessTtl: number;

  constructor(
    private readonly config: ConfigService,
    @Inject(DB) private readonly db: Db,
  ) {
    this.privateKey = fs.readFileSync(
      this.config.getOrThrow('JWT_PRIVATE_KEY_PATH'),
      'utf-8',
    );
    this.algorithm = this.config.get<jwt.Algorithm>('JWT_ALGORITHM', 'RS256');
    this.accessTtl = Number(this.config.get('JWT_ACCESS_TOKEN_TTL', 900));
  }

  @Public()
  @Post('login')
  async login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>) {
    // Verify tenant exists
    const [quota] = await this.db
      .select()
      .from(schema.quotas)
      .where(eq(schema.quotas.tenantId, body.tenantId));

    if (!quota) {
      throw new UnauthorizedException('Unknown tenant');
    }

    const accessToken = this.signAccess(body.userId, body.tenantId);
    const refreshToken = this.signRefresh(body.userId, body.tenantId);

    return { accessToken, refreshToken, expiresIn: this.accessTtl };
  }

  @Public()
  @Post('refresh')
  async refresh(@Body(new ZodPipe(refreshSchema)) body: z.infer<typeof refreshSchema>) {
    try {
      const publicKey = fs.readFileSync(
        this.config.getOrThrow('JWT_PUBLIC_KEY_PATH'),
        'utf-8',
      );
      const payload = jwt.verify(body.refreshToken, publicKey, {
        algorithms: [this.algorithm],
      }) as { sub: string; tenantId: string; type: string };

      if (payload.type !== 'refresh') {
        throw new UnauthorizedException('Invalid token type');
      }

      const accessToken = this.signAccess(payload.sub, payload.tenantId);
      return { accessToken, expiresIn: this.accessTtl };
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  private signAccess(userId: string, tenantId: string): string {
    return jwt.sign(
      { sub: userId, tenantId, roles: ['user'] },
      this.privateKey,
      { algorithm: this.algorithm, expiresIn: this.accessTtl },
    );
  }

  private signRefresh(userId: string, tenantId: string): string {
    return jwt.sign(
      { sub: userId, tenantId, type: 'refresh' },
      this.privateKey,
      { algorithm: this.algorithm, expiresIn: '7d' },
    );
  }
}

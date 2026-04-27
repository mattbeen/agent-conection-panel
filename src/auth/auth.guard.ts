import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';
import * as fs from 'fs';
import { IS_PUBLIC } from './public.decorator';

export interface JwtPayload {
  sub: string;
  tenantId: string;
  roles?: string[];
  iat?: number;
  exp?: number;
}

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly publicKey: string;
  private readonly algorithm: jwt.Algorithm;
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
  ) {
    this.publicKey = fs.readFileSync(
      this.config.getOrThrow('JWT_PUBLIC_KEY_PATH'),
      'utf-8',
    );
    this.algorithm = this.config.get<jwt.Algorithm>('JWT_ALGORITHM', 'RS256');
  }

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const token = this.extractToken(request);
    if (!token) throw new UnauthorizedException('Missing token');

    try {
      const payload = jwt.verify(token, this.publicKey, {
        algorithms: [this.algorithm],
      }) as JwtPayload;

      if (!payload.tenantId) throw new UnauthorizedException('Missing tenantId claim');

      request.user = payload;
      return true;
    } catch (err) {
      this.logger.warn(`Auth failed: ${(err as Error).message}`);
      throw new UnauthorizedException('Invalid token');
    }
  }

  private extractToken(request: any): string | undefined {
    const auth = request.headers?.authorization;
    if (auth?.startsWith('Bearer ')) return auth.slice(7);
    return undefined;
  }
}

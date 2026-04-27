import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Inject,
} from '@nestjs/common';
import { Observable, from, switchMap } from 'rxjs';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import { sql } from 'drizzle-orm';

/**
 * Sets Postgres RLS context (app.current_tenant_id) for every
 * authenticated request, providing defense-in-depth tenant isolation.
 */
@Injectable()
export class TenantInterceptor implements NestInterceptor {
  constructor(@Inject(DB) private readonly db: Db) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    const tenantId: string | undefined = request.user?.tenantId;

    if (!tenantId) return next.handle();

    return from(
      this.db.execute(
        sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`,
      ),
    ).pipe(switchMap(() => next.handle()));
  }
}

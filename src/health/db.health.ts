import { Injectable, Inject } from '@nestjs/common';
import { HealthIndicator, HealthIndicatorResult } from '@nestjs/terminus';
import { sql } from 'drizzle-orm';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';

@Injectable()
export class DbHealthIndicator extends HealthIndicator {
  constructor(@Inject(DB) private readonly db: Db) {
    super();
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    try {
      await this.db.execute(sql`SELECT 1`);
      return this.getStatus(key, true);
    } catch (err) {
      return this.getStatus(key, false, { message: (err as Error).message });
    }
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ApprovalsService } from './approvals.service';

@Injectable()
export class ApprovalsScheduler {
  private readonly logger = new Logger(ApprovalsScheduler.name);

  constructor(private readonly approvals: ApprovalsService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async expirePending() {
    try {
      const count = await this.approvals.expirePendingApprovals();
      if (count > 0) this.logger.log(`Expired ${count} approvals`);
    } catch (err) {
      this.logger.error('Expiry job failed', err);
    }
  }
}

import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { ApprovalsService } from './approvals.service';
import { ApprovalsController } from './approvals.controller';
import { ApprovalEventsListener } from './approval-events.listener';
import { ApprovalsScheduler } from './approvals.scheduler';

@Module({
  imports: [ScheduleModule.forRoot()],
  controllers: [ApprovalsController],
  providers: [ApprovalsService, ApprovalEventsListener, ApprovalsScheduler],
  exports: [ApprovalsService],
})
export class ApprovalsModule {}

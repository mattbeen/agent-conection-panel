import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { EventEnvelope } from '../shared/events/envelope';
import { ApprovalsService } from './approvals.service';

@Injectable()
export class ApprovalEventsListener {
  constructor(private readonly approvals: ApprovalsService) {}

  @OnEvent('run.approval.requested')
  async handle(envelope: EventEnvelope) {
    await this.approvals.createFromWorkerEvent(envelope);
  }
}

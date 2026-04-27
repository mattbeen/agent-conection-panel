import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { RunsService } from './runs.service';
import { SlackService } from '../slack/slack.service';
import type { EventEnvelope } from '../shared/events/envelope';
import type {
  RunCompletedPayload,
  RunFailedPayload,
  RunCancelledPayload,
  RunStartedPayload,
} from '../shared/events/event-types';

@Injectable()
export class ResultEventsListener {
  private readonly logger = new Logger(ResultEventsListener.name);

  constructor(
    private readonly runsService: RunsService,
    private readonly slack: SlackService,
  ) {}

  @OnEvent('run.result.run.completed')
  async onCompleted(envelope: EventEnvelope<RunCompletedPayload>) {
    const run = await this.runsService.findById(envelope.runId, envelope.tenantId);
    if (run.status === 'cancelling') {
      this.logger.log(`Dropping run.completed for ${envelope.runId} — cancelling wins`);
      return;
    }
    await this.runsService.transitionStatus(envelope.runId, 'running', 'completed', {
      completedAt: envelope.occurredAt,
    });

    if (run.source === 'slack') {
      this.logger.log(`Posting Slack result for run ${envelope.runId} team=${run.slackTeamId} user=${run.slackUserId}`);
      await this.slack.postRunCompleted(run, envelope.payload);
    }

    // Spawn reflection run (only for task runs)
    if (run.kind === 'task' || !run.kind) {
      await this.runsService.spawnReflection(run);
    }
  }

  @OnEvent('run.result.run.failed')
  async onFailed(envelope: EventEnvelope<RunFailedPayload>) {
    const run = await this.runsService.findById(envelope.runId, envelope.tenantId);
    if (run.status === 'cancelling') {
      this.logger.log(`Dropping run.failed for ${envelope.runId} — cancelling wins`);
      return;
    }
    await this.runsService.transitionStatus(envelope.runId, 'running', 'failed', {
      errorCode: envelope.payload.errorCode,
      errorMessage: envelope.payload.message,
    });

    if (run.source === 'slack') {
      await this.slack.postRunFailed(run, envelope.payload);
    }
  }

  @OnEvent('run.result.run.cancelled')
  async onCancelled(envelope: EventEnvelope<RunCancelledPayload>) {
    await this.runsService.transitionStatus(envelope.runId, 'cancelling', 'cancelled', {
      completedAt: envelope.occurredAt,
    });
  }

  @OnEvent('run.result.run.started')
  async onStarted(envelope: EventEnvelope<RunStartedPayload>) {
    await this.runsService.transitionStatus(envelope.runId, 'queued', 'running', {
      startedAt: envelope.occurredAt,
    });
  }
}

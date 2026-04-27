import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { KafkaConsumerService } from '../kafka.consumer.js';
import { KafkaProducerService, TOPICS } from '../kafka.producer.js';
import { validateEventEnvelope, normalizeEnvelope } from '../schemas/event-envelope.schema.js';
import { withRetry } from './retry.helper.js';
import type { EventEnvelope } from '../../shared/events/envelope.js';
import { getAllApprovalTopics } from '../topic-routing.js';

@Injectable()
export class ApprovalsConsumer implements OnModuleInit {
  private readonly logger = new Logger(ApprovalsConsumer.name);

  constructor(
    private readonly consumer: KafkaConsumerService,
    private readonly producer: KafkaProducerService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async onModuleInit() {
    await this.consumer.subscribe(
      getAllApprovalTopics(),
      'approvals',
      async ({ batch, resolveOffset, heartbeat }) => {
        for (const message of batch.messages) {
          const raw = message.value?.toString();
          if (!raw) continue;

          let envelope: EventEnvelope;
          try {
            envelope = JSON.parse(raw);
          } catch {
            await this.deadletter(message.key?.toString() ?? '', raw);
            resolveOffset(message.offset);
            await heartbeat();
            continue;
          }

          if (!validateEventEnvelope(envelope)) {
            this.logger.warn('Invalid envelope', validateEventEnvelope.errors);
            await this.deadletter(message.key?.toString() ?? '', raw);
            resolveOffset(message.offset);
            await heartbeat();
            continue;
          }

          const normalized = normalizeEnvelope(envelope);

          if (normalized.eventType !== 'approval.requested') {
            resolveOffset(message.offset);
            await heartbeat();
            continue;
          }

          try {
            await withRetry(
              () => this.process(normalized),
              3,
              100,
            );
          } catch (err) {
            this.logger.error('Retries exhausted', err);
            await this.deadletter(envelope.runId, raw);
          }

          resolveOffset(message.offset);
          await heartbeat();
        }
      },
    );
  }

  private async process(envelope: EventEnvelope) {
    this.eventEmitter.emit('run.approval.requested', envelope);
  }

  private async deadletter(key: string, value: string) {
    await this.producer.publish(TOPICS.DEADLETTER, key, JSON.parse(value));
  }
}

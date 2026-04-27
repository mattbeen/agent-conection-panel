import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Producer } from 'kafkajs';
import { EventEnvelope } from '../shared/events/envelope';

export const TOPICS = {
  RUN_REQUESTED: 'agent.run.requested',
  RUN_EVENTS: 'agent.run.events',
  RUN_RESULTS: 'agent.run.results',
  RUN_APPROVALS: 'agent.run.approvals',
  RUN_ADMIN: 'agent.run.admin',
  DEADLETTER: 'agent.deadletter',
} as const;

@Injectable()
export class KafkaProducerService implements OnModuleInit, OnModuleDestroy {
  private producer: Producer;
  private readonly logger = new Logger(KafkaProducerService.name);

  constructor(private readonly config: ConfigService) {
    const kafka = new Kafka({
      clientId: 'node-control-plane',
      brokers: this.config.getOrThrow<string>('KAFKA_BOOTSTRAP_SERVERS').split(','),
    });
    this.producer = kafka.producer({ idempotent: true });
  }

  async onModuleInit() {
    await this.producer.connect();
    this.logger.log('Kafka producer connected');
  }

  async onModuleDestroy() {
    await this.producer.disconnect();
  }

  async publish(topic: string, key: string, event: EventEnvelope) {
    await this.producer.send({
      topic,
      messages: [{ key, value: JSON.stringify(event) }],
    });
  }
}

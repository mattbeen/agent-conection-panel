import { Injectable, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachBatchPayload } from 'kafkajs';

export type BatchHandler = (payload: EachBatchPayload) => Promise<void>;

@Injectable()
export class KafkaConsumerService implements OnModuleDestroy {
  private consumers: Consumer[] = [];
  private readonly kafka: Kafka;
  private readonly logger = new Logger(KafkaConsumerService.name);

  constructor(private readonly config: ConfigService) {
    this.kafka = new Kafka({
      clientId: 'node-control-plane',
      brokers: this.config.getOrThrow<string>('KAFKA_BOOTSTRAP_SERVERS').split(','),
    });
  }

  async subscribe(
    topics: string[],
    groupSuffix: string,
    handler: BatchHandler,
  ) {
    const groupId = `${this.config.getOrThrow('KAFKA_CONSUMER_GROUP')}-${groupSuffix}`;
    const consumer = this.kafka.consumer({ groupId });

    await consumer.connect();
    for (const topic of topics) {
      await consumer.subscribe({ topic, fromBeginning: false });
    }

    await consumer.run({
      eachBatch: async (payload) => {
        try {
          await handler(payload);
        } catch (err) {
          this.logger.error(`Consumer [${groupSuffix}] batch error`, err);
        }
      },
    });

    this.consumers.push(consumer);
    this.logger.log(`Consumer [${groupSuffix}] subscribed to ${topics.join(', ')}`);
  }

  async onModuleDestroy() {
    await Promise.all(this.consumers.map((c) => c.disconnect()));
  }
}

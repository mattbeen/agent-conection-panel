import { Module, Global } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { KafkaProducerService } from './kafka.producer.js';
import { KafkaConsumerService } from './kafka.consumer.js';
import { RunEventsConsumer } from './consumers/run-events.consumer.js';
import { RunResultsConsumer } from './consumers/run-results.consumer.js';
import { ApprovalsConsumer } from './consumers/approvals.consumer.js';

@Global()
@Module({
  imports: [EventEmitterModule.forRoot({ wildcard: true, delimiter: '.' })],
  providers: [
    KafkaProducerService,
    KafkaConsumerService,
    RunEventsConsumer,
    RunResultsConsumer,
    ApprovalsConsumer,
  ],
  exports: [KafkaProducerService, KafkaConsumerService],
})
export class KafkaModule {}

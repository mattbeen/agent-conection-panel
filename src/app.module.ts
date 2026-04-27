import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { DbModule } from './db/db.module';
import { KafkaModule } from './kafka/kafka.module';
import { AuthModule } from './auth/auth.module';
import { ThreadsModule } from './threads/threads.module';
import { RunsModule } from './runs/runs.module';
import { StreamModule } from './stream/stream.module';
import { ApprovalsModule } from './approvals/approvals.module';
import { QuotasModule } from './quotas/quotas.module';
import { HealthModule } from './health/health.module';
import { MetricsModule } from './metrics/metrics.module';
import { SlackModule } from './slack/slack.module';
import { ChannelsModule } from './channels/channels.module';
import { MemoryModule } from './memory/memory.module';
import { LoggingInterceptor } from './shared/interceptors/logging.interceptor';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DbModule,
    KafkaModule,
    MetricsModule,
    AuthModule,
    HealthModule,
    ThreadsModule,
    RunsModule,
    StreamModule,
    ApprovalsModule,
    QuotasModule,
    SlackModule,
    ChannelsModule,
    MemoryModule,
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
  ],
})
export class AppModule {}

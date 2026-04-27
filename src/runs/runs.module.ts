import { Module, forwardRef } from '@nestjs/common';
import { RunsService } from './runs.service';
import { RunsController } from './runs.controller';
import { ResultEventsListener } from './result-events.listener';
import { ThreadsModule } from '../threads/threads.module';
import { SlackModule } from '../slack/slack.module';

@Module({
  imports: [forwardRef(() => ThreadsModule), forwardRef(() => SlackModule)],
  controllers: [RunsController],
  providers: [RunsService, ResultEventsListener],
  exports: [RunsService],
})
export class RunsModule {}

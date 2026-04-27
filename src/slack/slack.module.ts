import { Module, forwardRef } from '@nestjs/common';
import { SlackController } from './slack.controller';
import { SlackSignatureGuard } from './slack-signature.guard';
import { SlackMappingService } from './slack-mapping.service';
import { SlackInstallationService } from './slack-installation.service';
import { SlackService } from './slack.service';
import { SlackEventsService } from './slack-events.service';
import { RunsModule } from '../runs/runs.module';

@Module({
  imports: [forwardRef(() => RunsModule)],
  controllers: [SlackController],
  providers: [
    SlackSignatureGuard,
    SlackMappingService,
    SlackInstallationService,
    SlackService,
    SlackEventsService,
  ],
  exports: [SlackInstallationService, SlackService],
})
export class SlackModule {}

import { Module, forwardRef } from '@nestjs/common';
import { StreamService } from './stream.service';
import { StreamController } from './stream.controller';
import { RunsModule } from '../runs/runs.module';

@Module({
  imports: [forwardRef(() => RunsModule)],
  controllers: [StreamController],
  providers: [StreamService],
  exports: [StreamService],
})
export class StreamModule {}

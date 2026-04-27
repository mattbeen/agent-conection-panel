import { Global, Module } from '@nestjs/common';
import { ChannelConfigService } from './channel-config.service';
import { ChannelConfigController } from './channel-config.controller';

@Global()
@Module({
  controllers: [ChannelConfigController],
  providers: [ChannelConfigService],
  exports: [ChannelConfigService],
})
export class ChannelsModule {}

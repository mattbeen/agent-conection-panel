import { Controller, Get, Post, Patch, Delete, Param, Body } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { ZodPipe } from '../shared/validation/zod-pipe';
import { ChannelConfigService } from './channel-config.service';

const createSchema = z.object({
  channelType: z.enum(['slack', 'discord', 'teams', 'webhook']),
  name: z.string().min(1),
  credentials: z.record(z.string(), z.unknown()),
  settings: z.record(z.string(), z.unknown()).optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  credentials: z.record(z.string(), z.unknown()).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  enabled: z.boolean().optional(),
});

@Controller('channels')
export class ChannelConfigController {
  constructor(private readonly configs: ChannelConfigService) {}

  @Get()
  list(@CurrentUser() user: JwtPayload) {
    return this.configs.listByTenant(user.tenantId);
  }

  @Get(':id')
  findOne(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.configs.getById(id);
  }

  @Post()
  create(
    @CurrentUser() user: JwtPayload,
    @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>,
  ) {
    return this.configs.create(user.tenantId, body.channelType, body.name, body.credentials, body.settings);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body(new ZodPipe(updateSchema)) body: z.infer<typeof updateSchema>,
  ) {
    return this.configs.update(id, user.tenantId, body);
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.configs.remove(id, user.tenantId);
  }
}

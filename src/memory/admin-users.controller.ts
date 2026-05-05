import { Controller, Get, Param } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { Roles } from '../auth/roles.decorator';
import { MemoryService } from './memory.service';

@Controller('admin/users')
@Roles('admin')
export class AdminUsersController {
  constructor(private readonly memory: MemoryService) {}

  @Get(':userId/preferences')
  getPreferences(
    @CurrentUser() user: JwtPayload,
    @Param('userId') userId: string,
  ) {
    return this.memory.getUserPreferences(user.tenantId, userId);
  }
}

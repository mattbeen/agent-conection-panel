import { Controller, Get, Delete, Param, Query } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { MemoryService } from './memory.service';

@Controller('memory')
export class MemoryController {
  constructor(private readonly memory: MemoryService) {}

  @Get('threads/:threadId/summaries')
  getSummaries(
    @CurrentUser() user: JwtPayload,
    @Param('threadId') threadId: string,
    @Query('limit') limit?: string,
  ) {
    return this.memory.getThreadSummaries(user.tenantId, threadId, Number(limit) || 10);
  }

  @Get('long-term')
  getLongTerm(@CurrentUser() user: JwtPayload) {
    return this.memory.getLongTermMemories(user.tenantId, user.sub);
  }

  @Delete('long-term/:id')
  deleteMemory(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.memory.deleteMemory(user.tenantId, id);
  }
}

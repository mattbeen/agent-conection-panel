import { Module } from '@nestjs/common';
import { MemoryController } from './memory.controller';
import { AdminUsersController } from './admin-users.controller';
import { MemoryService } from './memory.service';

@Module({
  controllers: [MemoryController, AdminUsersController],
  providers: [MemoryService],
  exports: [MemoryService],
})
export class MemoryModule {}

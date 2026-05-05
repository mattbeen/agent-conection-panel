import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Param,
  Body,
  HttpCode,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../shared/validation/zod-pipe';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { ThreadsService } from './threads.service';
import { RunsService } from '../runs/runs.service';

const createThreadSchema = z.object({
  title: z.string().optional(),
});

const updateThreadSchema = z.object({
  title: z.string().min(1),
});

const createRunSchema = z.object({
  message: z.string().min(1),
  agentProfile: z.enum(['code-agent', 'research-agent', 'swarm']),
  checkpointId: z.string().min(1).optional(),
  checkpointNs: z.string().min(1).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

@Controller('threads')
export class ThreadsController {
  constructor(
    private readonly threads: ThreadsService,
    private readonly runs: RunsService,
  ) {}

  @Get()
  list(@CurrentUser() user: JwtPayload) {
    return this.threads.listByUser(user.tenantId, user.sub);
  }

  @Post()
  @HttpCode(201)
  create(
    @CurrentUser() user: JwtPayload,
    @Body(new ZodPipe(createThreadSchema)) body: z.infer<typeof createThreadSchema>,
  ) {
    return this.threads.create(user.tenantId, user.sub, body.title);
  }

  @Post(':threadId/messages')
  @HttpCode(202)
  createRun(
    @CurrentUser() user: JwtPayload,
    @Param('threadId') threadId: string,
    @Body(new ZodPipe(createRunSchema)) body: z.infer<typeof createRunSchema>,
  ) {
    return this.runs.create(
      user.tenantId,
      user.sub,
      threadId,
      body.message,
      body.agentProfile,
      body.checkpointId,
      body.checkpointNs,
      body.metadata,
    );
  }

  @Get(':threadId/messages')
  getMessages(
    @CurrentUser() user: JwtPayload,
    @Param('threadId') threadId: string,
  ) {
    return this.threads.getMessages(threadId, user.tenantId);
  }

  @Get(':threadId')
  findOne(
    @CurrentUser() user: JwtPayload,
    @Param('threadId') threadId: string,
  ) {
    return this.threads.findById(threadId, user.tenantId);
  }

  @Patch(':threadId')
  updateTitle(
    @CurrentUser() user: JwtPayload,
    @Param('threadId') threadId: string,
    @Body(new ZodPipe(updateThreadSchema)) body: z.infer<typeof updateThreadSchema>,
  ) {
    return this.threads.updateTitle(threadId, user.tenantId, body.title);
  }

  @Delete(':threadId')
  archive(
    @CurrentUser() user: JwtPayload,
    @Param('threadId') threadId: string,
  ) {
    return this.threads.archive(threadId, user.tenantId);
  }
}

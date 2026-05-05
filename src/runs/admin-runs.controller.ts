import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { Roles } from '../auth/roles.decorator';
import { ZodPipe } from '../shared/validation/zod-pipe';
import { RunsService } from './runs.service';

const redoRunSchema = z.object({
  source_checkpoint_id: z.string().min(1),
  instruction: z.string().min(1).optional(),
  branch_mode: z.enum(['branch', 'reuse']).default('branch'),
  agent_profile: z.string().min(1).optional(),
  workspace_id: z.string().min(1).optional(),
});

@Controller('admin/runs')
@Roles('admin')
export class AdminRunsController {
  constructor(private readonly runs: RunsService) {}

  @Post(':runId/redo')
  @HttpCode(202)
  redoRun(
    @CurrentUser() user: JwtPayload,
    @Param('runId') runId: string,
    @Body(new ZodPipe(redoRunSchema)) body: z.infer<typeof redoRunSchema>,
  ) {
    return this.runs.redoFromCheckpoint({
      tenantId: user.tenantId,
      requestedBy: user.sub,
      runId,
      sourceCheckpointId: body.source_checkpoint_id,
      instruction: body.instruction,
      branchMode: body.branch_mode,
      agentProfile: body.agent_profile,
      workspaceId: body.workspace_id,
    });
  }

  @Get(':runId/checkpoints')
  listCheckpoints(
    @CurrentUser() user: JwtPayload,
    @Param('runId') runId: string,
  ) {
    return this.runs.listCheckpoints(runId, user.tenantId);
  }
}

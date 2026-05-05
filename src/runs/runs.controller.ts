import { Controller, Get, Post, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { RunsService } from './runs.service';

@Controller('runs')
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  @Get(':runId')
  findOne(
    @CurrentUser() user: JwtPayload,
    @Param('runId') runId: string,
  ) {
    return this.runs.findById(runId, user.tenantId);
  }

  @Get(':runId/events')
  findEvents(
    @CurrentUser() user: JwtPayload,
    @Param('runId') runId: string,
    @Query('afterSequence') afterSequence?: string,
  ) {
    return this.runs.findEvents(
      runId,
      user.tenantId,
      afterSequence !== undefined ? Number(afterSequence) : undefined,
    );
  }

  @Post(':runId/cancel')
  cancel(
    @CurrentUser() user: JwtPayload,
    @Param('runId') runId: string,
  ) {
    return this.runs.cancel(runId, user.tenantId, user.sub);
  }

  @Get(':runId/artifacts')
  listArtifacts(
    @CurrentUser() user: JwtPayload,
    @Param('runId') runId: string,
  ) {
    return this.runs.getArtifactUris(runId, user.tenantId);
  }

  @Get(':runId/artifact')
  async downloadArtifact(
    @CurrentUser() user: JwtPayload,
    @Param('runId') runId: string,
    @Res() res: Response,
  ) {
    const { stream, filename, contentType } = await this.runs.getArtifact(runId, user.tenantId);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    (stream as any).pipe(res);
  }
}

import { Controller, Post, Get, Param, Body } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { ZodPipe } from '../shared/validation/zod-pipe';
import { ApprovalsService } from './approvals.service';

const resolveSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  feedback: z.string().optional(),
});

@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  listPending(@CurrentUser() user: JwtPayload) {
    return this.approvals.listPendingByTenant(user.tenantId);
  }

  @Get(':approvalId')
  findOne(
    @CurrentUser() user: JwtPayload,
    @Param('approvalId') approvalId: string,
  ) {
    return this.approvals.findById(approvalId, user.tenantId);
  }

  @Post(':approvalId/resolve')
  resolve(
    @CurrentUser() user: JwtPayload,
    @Param('approvalId') approvalId: string,
    @Body(new ZodPipe(resolveSchema)) body: z.infer<typeof resolveSchema>,
  ) {
    return this.approvals.resolve(
      approvalId,
      user.tenantId,
      user.sub,
      body.decision,
      body.feedback,
    );
  }
}

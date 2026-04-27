import {
  Controller,
  Get,
  Param,
  Req,
  Res,
  Headers,
  Inject,
} from '@nestjs/common';
import type { Response } from 'express';
import { eq, and, gt } from 'drizzle-orm';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/auth.guard';
import { StreamService } from './stream.service';
import { DB } from '../db/db.module';
import type { Db } from '../db/db.module';
import * as schema from '../db/schema';
import { RunsService } from '../runs/runs.service';

@Controller('runs')
export class StreamController {
  constructor(
    private readonly stream: StreamService,
    private readonly runs: RunsService,
    @Inject(DB) private readonly db: Db,
  ) {}

  @Get(':runId/stream')
  async sse(
    @Param('runId') runId: string,
    @CurrentUser() user: JwtPayload,
    @Headers('last-event-id') lastEventId: string | undefined,
    @Res() res: Response,
  ) {
    // Verify run belongs to tenant
    const run = await this.runs.findById(runId, user.tenantId);

    // Set SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    // Catchup: replay missed events from DB if reconnecting
    if (lastEventId) {
      const afterSequence = parseInt(lastEventId, 10);
      if (!isNaN(afterSequence)) {
        const missed = await this.db
          .select()
          .from(schema.runEvents)
          .where(
            and(
              eq(schema.runEvents.runId, runId),
              gt(schema.runEvents.sequence, afterSequence),
            ),
          )
          .orderBy(schema.runEvents.sequence);

        for (const evt of missed) {
          const data = evt.payload as Record<string, unknown>;
          res.write(`event: ${evt.eventType}\nid: ${evt.sequence}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      }
    }

    // If run is already terminal, send final status and close
    if (['completed', 'failed', 'cancelled'].includes(run.status)) {
      res.write(`event: run.${run.status}\nid: done\ndata: {"status":"${run.status}"}\n\n`);
      res.end();
      return;
    }

    // Register for live events
    this.stream.addConnection(runId, user.tenantId, res);
  }
}

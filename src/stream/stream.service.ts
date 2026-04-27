import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Response } from 'express';
import type { EventEnvelope } from '../shared/events/envelope';
import { normalizeEvent } from './event-normalizer';
import { MetricsService } from '../metrics/metrics.service';

interface SseConnection {
  res: Response;
  tenantId: string;
}

@Injectable()
export class StreamService implements OnModuleDestroy {
  private readonly logger = new Logger(StreamService.name);
  private readonly connections = new Map<string, Set<SseConnection>>();
  private heartbeatInterval: NodeJS.Timeout;

  constructor(private readonly metrics: MetricsService) {
    this.heartbeatInterval = setInterval(() => this.sendHeartbeats(), 15_000);
  }

  addConnection(runId: string, tenantId: string, res: Response) {
    if (!this.connections.has(runId)) {
      this.connections.set(runId, new Set());
    }
    const conn: SseConnection = { res, tenantId };
    this.connections.get(runId)!.add(conn);
    this.metrics.sseConnections.inc();

    res.on('close', () => {
      this.connections.get(runId)?.delete(conn);
      if (this.connections.get(runId)?.size === 0) {
        this.connections.delete(runId);
      }
      this.metrics.sseConnections.dec();
    });
  }

  private send(runId: string, tenantId: string, event: string, id: string | number, data: unknown) {
    const conns = this.connections.get(runId);
    if (!conns) return;

    const payload = `event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const conn of conns) {
      if (conn.tenantId !== tenantId) continue;
      conn.res.write(payload);
    }
  }

  private sendHeartbeats() {
    for (const conns of this.connections.values()) {
      for (const conn of conns) {
        conn.res.write(':heartbeat\n\n');
      }
    }
  }

  @OnEvent('run.event.**')
  handleRunEvent(envelope: EventEnvelope) {
    const { event, data } = normalizeEvent(envelope);
    const id = (data['sequence'] as number) ?? envelope.eventId;
    this.send(envelope.runId, envelope.tenantId, event, id, data);
  }

  @OnEvent('run.result.**')
  handleRunResult(envelope: EventEnvelope) {
    const { event, data } = normalizeEvent(envelope);
    this.send(envelope.runId, envelope.tenantId, event, envelope.eventId, data);

    if (['run.completed', 'run.failed', 'run.cancelled'].includes(envelope.eventType)) {
      const conns = this.connections.get(envelope.runId);
      if (conns) {
        for (const conn of conns) {
          if (conn.tenantId === envelope.tenantId) conn.res.end();
        }
      }
    }
  }

  @OnEvent('run.approval.requested')
  handleApprovalRequired(envelope: EventEnvelope) {
    const { event, data } = normalizeEvent(envelope);
    this.send(envelope.runId, envelope.tenantId, event, envelope.eventId, data);
  }

  onModuleDestroy() {
    clearInterval(this.heartbeatInterval);

    // Drain all SSE connections
    this.logger.log(`Draining ${this.connections.size} SSE run channels`);
    for (const conns of this.connections.values()) {
      for (const conn of conns) {
        conn.res.write('event: shutdown\ndata: {"reason":"server_shutdown"}\n\n');
        conn.res.end();
      }
    }
    this.connections.clear();
  }
}

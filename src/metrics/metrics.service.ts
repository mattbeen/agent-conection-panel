import { Injectable } from '@nestjs/common';
import {
  Registry,
  Histogram,
  Gauge,
  Counter,
  collectDefaultMetrics,
} from 'prom-client';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  readonly httpDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request latency in seconds',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 5],
    registers: [this.registry],
  });

  readonly sseConnections = new Gauge({
    name: 'sse_active_connections',
    help: 'Number of active SSE connections',
    registers: [this.registry],
  });

  readonly runTransitions = new Counter({
    name: 'run_state_transitions_total',
    help: 'Run state transitions',
    labelNames: ['from', 'to'] as const,
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
  }

  async getMetrics(): Promise<string> {
    return this.registry.metrics();
  }
}

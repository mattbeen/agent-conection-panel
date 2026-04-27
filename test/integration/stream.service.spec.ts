import { Test } from '@nestjs/testing';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { StreamService } from '../../src/stream/stream.service';
import { MetricsService } from '../../src/metrics/metrics.service';

describe('StreamService', () => {
  let service: StreamService;

  const mockMetrics = {
    sseConnections: { inc: jest.fn(), dec: jest.fn() },
    httpDuration: { observe: jest.fn() },
    runTransitions: { inc: jest.fn() },
    registry: { contentType: 'text/plain', metrics: jest.fn() },
  };

  const mockRes = () =>
    ({ write: jest.fn(), end: jest.fn(), on: jest.fn() }) as any;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        StreamService,
        { provide: MetricsService, useValue: mockMetrics },
      ],
    }).compile();

    service = module.get(StreamService);
  });

  afterEach(() => service.onModuleDestroy());

  it('sends event to matching tenant', () => {
    const res = mockRes();
    service.addConnection('run_1', 'tenant_A', res);

    service.handleRunEvent({
      eventId: '1',
      eventType: 'message.delta',
      eventVersion: 1,
      occurredAt: '',
      tenantId: 'tenant_A',
      userId: 'u',
      threadId: 'th',
      runId: 'run_1',
      correlationId: 'c',
      producer: 'test',
      payload: { delta: 'hi', sequence: 1 },
    });

    expect(res.write).toHaveBeenCalled();
  });

  it('tenant isolation', () => {
    const res = mockRes();
    service.addConnection('run_1', 'tenant_A', res);

    service.handleRunEvent({
      eventId: '1',
      eventType: 'message.delta',
      eventVersion: 1,
      occurredAt: '',
      tenantId: 'tenant_B',
      userId: 'u',
      threadId: 'th',
      runId: 'run_1',
      correlationId: 'c',
      producer: 'test',
      payload: { delta: 'x', sequence: 1 },
    });

    expect(res.write).not.toHaveBeenCalled();
  });

  it('terminal event closes connection', () => {
    const res = mockRes();
    service.addConnection('run_1', 'tenant_A', res);

    service.handleRunResult({
      eventId: '1',
      eventType: 'run.completed',
      eventVersion: 1,
      occurredAt: '',
      tenantId: 'tenant_A',
      userId: 'u',
      threadId: 'th',
      runId: 'run_1',
      correlationId: 'c',
      producer: 'test',
      payload: { status: 'completed' },
    });

    expect(res.end).toHaveBeenCalled();
  });

  it('onModuleDestroy drains connections', () => {
    const res = mockRes();
    service.addConnection('run_1', 'tenant_A', res);

    service.onModuleDestroy();

    expect(res.write).toHaveBeenCalledWith(expect.stringContaining('shutdown'));
    expect(res.end).toHaveBeenCalled();
  });
});

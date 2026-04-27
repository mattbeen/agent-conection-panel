import { Test } from '@nestjs/testing';
import { ResultEventsListener } from '../../src/runs/result-events.listener';
import { RunsService } from '../../src/runs/runs.service';
import { SlackService } from '../../src/slack/slack.service';

describe('ResultEventsListener', () => {
  let listener: ResultEventsListener;
  let mockRunsService: Record<string, jest.Mock>;
  let mockSlackService: Record<string, jest.Mock>;

  const envelope = (overrides: Record<string, unknown> = {}) => ({
    eventId: '1',
    eventType: 'test',
    eventVersion: 1,
    occurredAt: '2026-01-01T00:00:00Z',
    tenantId: 't',
    userId: 'u',
    threadId: 'th',
    runId: 'run_1',
    correlationId: 'c',
    producer: 'test',
    payload: {},
    ...overrides,
  });

  beforeEach(async () => {
    mockRunsService = {
      findById: jest.fn(),
      transitionStatus: jest.fn(),
      create: jest.fn(),
      findEvents: jest.fn(),
      cancel: jest.fn(),
      spawnReflection: jest.fn(),
    };

    mockSlackService = {
      postRunCompleted: jest.fn(),
      postRunFailed: jest.fn(),
      postMessage: jest.fn(),
    };

    const module = await Test.createTestingModule({
      providers: [
        ResultEventsListener,
        { provide: RunsService, useValue: mockRunsService },
        { provide: SlackService, useValue: mockSlackService },
      ],
    }).compile();

    listener = module.get(ResultEventsListener);
  });

  it('run.started transitions queued to running', async () => {
    const env = envelope({ eventType: 'run.started' });
    await listener.onStarted(env as any);

    expect(mockRunsService.transitionStatus).toHaveBeenCalledWith(
      'run_1', 'queued', 'running', { startedAt: env.occurredAt },
    );
  });

  it('run.completed transitions running to completed', async () => {
    mockRunsService.findById.mockResolvedValue({ status: 'running' });
    const env = envelope({ eventType: 'run.completed', payload: { status: 'completed' } });

    await listener.onCompleted(env as any);

    expect(mockRunsService.transitionStatus).toHaveBeenCalledWith(
      'run_1', 'running', 'completed', { completedAt: env.occurredAt },
    );
  });

  it('run.completed dropped when cancelling', async () => {
    mockRunsService.findById.mockResolvedValue({ status: 'cancelling' });
    const env = envelope({ eventType: 'run.completed', payload: { status: 'completed' } });

    await listener.onCompleted(env as any);

    expect(mockRunsService.transitionStatus).not.toHaveBeenCalled();
  });

  it('run.failed transitions running to failed', async () => {
    mockRunsService.findById.mockResolvedValue({ status: 'running' });
    const env = envelope({
      eventType: 'run.failed',
      payload: { status: 'failed', errorCode: 'E01', retryable: false, message: 'boom' },
    });

    await listener.onFailed(env as any);

    expect(mockRunsService.transitionStatus).toHaveBeenCalledWith(
      'run_1', 'running', 'failed', { errorCode: 'E01', errorMessage: 'boom' },
    );
  });

  it('run.failed dropped when cancelling', async () => {
    mockRunsService.findById.mockResolvedValue({ status: 'cancelling' });
    const env = envelope({
      eventType: 'run.failed',
      payload: { status: 'failed', errorCode: 'E01', retryable: false, message: 'boom' },
    });

    await listener.onFailed(env as any);

    expect(mockRunsService.transitionStatus).not.toHaveBeenCalled();
  });

  it('run.cancelled transitions cancelling to cancelled', async () => {
    const env = envelope({ eventType: 'run.cancelled', payload: { status: 'cancelled' } });

    await listener.onCancelled(env as any);

    expect(mockRunsService.transitionStatus).toHaveBeenCalledWith(
      'run_1', 'cancelling', 'cancelled', { completedAt: env.occurredAt },
    );
  });
});

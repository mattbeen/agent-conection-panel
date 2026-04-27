import { EventEnvelope } from '../../src/shared/events/envelope';

export function makeEnvelope<T>(
  overrides: Partial<EventEnvelope<T>> & { eventType: string; payload: T },
): EventEnvelope<T> {
  return {
    eventId: crypto.randomUUID(),
    eventVersion: 1,
    occurredAt: new Date().toISOString(),
    tenantId: 'tenant_test',
    userId: 'user_test',
    threadId: 'thread_test',
    runId: 'run_test',
    correlationId: crypto.randomUUID(),
    producer: 'test',
    ...overrides,
  };
}

import { normalizeEvent } from '../../src/stream/event-normalizer';
import { EventEnvelope } from '../../src/shared/events/envelope';

function envelope(eventType: string, payload: Record<string, unknown>): EventEnvelope {
  return { eventId: '1', eventType, eventVersion: 1, occurredAt: '', tenantId: 't', userId: 'u', threadId: 'th', runId: 'r', correlationId: 'c', producer: 'test', payload };
}

describe('Event Normalizer', () => {
  it('strips workspaceId', () => {
    const { data } = normalizeEvent(envelope('run.started', { workspaceId: 'ws_1' }));
    expect(data).not.toHaveProperty('workspaceId');
  });
  it('strips checkpointNs', () => {
    const { data } = normalizeEvent(envelope('run.started', { checkpointNs: 'default' }));
    expect(data).not.toHaveProperty('checkpointNs');
  });
  it('strips requestedBy', () => {
    const { data } = normalizeEvent(envelope('run.started', { requestedBy: 'u1' }));
    expect(data).not.toHaveProperty('requestedBy');
  });
  it('redacts tool.started args', () => {
    const { data } = normalizeEvent(envelope('tool.started', { toolName: 'x', args: { q: 'secret' } }));
    expect(data['args']).toBe('[redacted]');
  });
  it('preserves message.delta payload', () => {
    const { data } = normalizeEvent(envelope('message.delta', { role: 'assistant', delta: 'hi', sequence: 1 }));
    expect(data).toEqual({ role: 'assistant', delta: 'hi', sequence: 1 });
  });
  it('returns correct event name', () => {
    const { event } = normalizeEvent(envelope('tool.finished', {}));
    expect(event).toBe('tool.finished');
  });
});

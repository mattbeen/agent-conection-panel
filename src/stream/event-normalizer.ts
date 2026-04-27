import { EventEnvelope } from '../shared/events/envelope';

/**
 * Strips internal/worker fields from Kafka events before sending to clients.
 * Returns a stable client-facing event shape: { eventType, data, sequence? }
 */
export function normalizeEvent(envelope: EventEnvelope): {
  event: string;
  data: Record<string, unknown>;
} {
  const { eventType, payload } = envelope;
  const data = { ...(payload as Record<string, unknown>) };

  // Strip internal fields that clients should never see
  delete data['workspaceId'];
  delete data['checkpointNs'];
  delete data['requestedBy'];

  // Redact tool args (may contain sensitive data)
  if (eventType === 'tool.started' && data['args']) {
    data['args'] = '[redacted]';
  }

  return { event: eventType, data };
}

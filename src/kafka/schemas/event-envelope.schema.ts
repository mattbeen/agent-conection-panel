import Ajv from 'ajv';

const eventEnvelopeSchema = {
  type: 'object',
  properties: {
    eventId: { type: 'string' },
    event_id: { type: 'string' },
    eventType: { type: 'string' },
    event_type: { type: 'string' },
    eventVersion: { type: 'integer' },
    event_version: { type: 'integer' },
    occurredAt: { type: 'string' },
    occurred_at: { type: 'string' },
    tenantId: { type: 'string' },
    tenant_id: { type: 'string' },
    userId: { type: 'string' },
    user_id: { type: 'string' },
    threadId: { type: 'string' },
    thread_id: { type: 'string' },
    runId: { type: 'string' },
    run_id: { type: 'string' },
    correlationId: { type: 'string' },
    correlation_id: { type: 'string' },
    producer: { type: 'string' },
    payload: { type: 'object' },
  },
  required: ['producer', 'payload'],
  additionalProperties: true,
} as const;

const ajv = new Ajv();
export const validateEventEnvelope = ajv.compile(eventEnvelopeSchema);

import type { EventEnvelope } from '../../shared/events/envelope';

/**
 * Normalizes a snake_case or camelCase envelope into the canonical camelCase shape.
 */
export function normalizeEnvelope(raw: any): EventEnvelope {
  return {
    eventId: raw.eventId ?? raw.event_id,
    eventType: raw.eventType ?? raw.event_type,
    eventVersion: raw.eventVersion ?? raw.event_version,
    occurredAt: raw.occurredAt ?? raw.occurred_at,
    tenantId: raw.tenantId ?? raw.tenant_id,
    userId: raw.userId ?? raw.user_id,
    threadId: raw.threadId ?? raw.thread_id,
    runId: raw.runId ?? raw.run_id,
    correlationId: raw.correlationId ?? raw.correlation_id,
    producer: raw.producer,
    payload: raw.payload,
  };
}

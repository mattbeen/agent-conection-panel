export interface EventEnvelope<T = unknown> {
  eventId: string;
  eventType: string;
  eventVersion: number;
  occurredAt: string;
  tenantId: string;
  userId: string;
  threadId: string;
  runId: string;
  correlationId: string;
  producer: string;
  payload: T;
}

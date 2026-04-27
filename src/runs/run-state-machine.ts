import { BadRequestException } from '@nestjs/common';

export const RUN_STATUSES = [
  'queued',
  'running',
  'waiting_approval',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
] as const;

const TRANSITIONS: Record<string, readonly string[]> = {
  queued: ['running', 'cancelled'],
  running: ['waiting_approval', 'cancelling', 'completed', 'failed'],
  waiting_approval: ['running', 'cancelling', 'cancelled'],
  cancelling: ['cancelled'],
};

export function assertTransition(from: string, to: string): void {
  const allowed = TRANSITIONS[from];
  if (!allowed || !allowed.includes(to)) {
    throw new BadRequestException(`Invalid transition: ${from} → ${to}`);
  }
}

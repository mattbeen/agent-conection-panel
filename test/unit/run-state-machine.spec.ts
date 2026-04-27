import { BadRequestException } from '@nestjs/common';
import { assertTransition } from '../../src/runs/run-state-machine';

describe('Run State Machine', () => {
  const valid: [string, string][] = [
    ['queued', 'running'], ['queued', 'cancelled'],
    ['running', 'waiting_approval'], ['running', 'cancelling'],
    ['running', 'completed'], ['running', 'failed'],
    ['waiting_approval', 'running'], ['waiting_approval', 'cancelling'],
    ['waiting_approval', 'cancelled'], ['cancelling', 'cancelled'],
  ];
  it.each(valid)('%s → %s should be valid', (from, to) => {
    expect(() => assertTransition(from, to)).not.toThrow();
  });

  const invalid: [string, string][] = [
    ['cancelling', 'completed'], ['cancelling', 'failed'],
    ['completed', 'running'], ['failed', 'running'],
    ['cancelled', 'running'], ['unknown', 'running'],
  ];
  it.each(invalid)('%s → %s should throw', (from, to) => {
    expect(() => assertTransition(from, to)).toThrow(BadRequestException);
  });
});

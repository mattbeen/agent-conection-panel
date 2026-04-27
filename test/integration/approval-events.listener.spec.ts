import { Test } from '@nestjs/testing';
import { ApprovalEventsListener } from '../../src/approvals/approval-events.listener';
import { ApprovalsService } from '../../src/approvals/approvals.service';

describe('ApprovalEventsListener', () => {
  let listener: ApprovalEventsListener;
  let mockApprovals: Record<string, jest.Mock>;

  beforeEach(async () => {
    mockApprovals = { createFromWorkerEvent: jest.fn() };

    const module = await Test.createTestingModule({
      providers: [
        ApprovalEventsListener,
        { provide: ApprovalsService, useValue: mockApprovals },
      ],
    }).compile();

    listener = module.get(ApprovalEventsListener);
  });

  it('creates approval from worker event', async () => {
    const envelope = {
      eventId: '1',
      eventType: 'approval.requested',
      eventVersion: 1,
      occurredAt: '',
      tenantId: 't',
      userId: 'u',
      threadId: 'th',
      runId: 'run_1',
      correlationId: 'c',
      producer: 'python-worker',
      payload: {
        approvalId: 'apr_1',
        actionType: 'send_message',
        toolName: 'slack.send_message',
        toolInput: { channel: 'C123' },
        summary: 'Send message',
        reasoning: 'External side effect',
        riskLevel: 'medium',
        requestedByAgent: 'research_agent',
        expiresAt: '2026-04-17T13:00:00Z',
      },
    };

    await listener.handle(envelope as any);

    expect(mockApprovals.createFromWorkerEvent).toHaveBeenCalledWith(envelope);
  });
});

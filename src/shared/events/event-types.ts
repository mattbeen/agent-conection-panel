// ── Shared ────────────────────────────────────────────────

export interface Source {
  id: string;
  title: string;
  url: string;
  provider: string;
}

// ── Payloads produced by Node ─────────────────────────────

export interface RunRequestedPayload {
  message: string;
  agentProfile: string;
  workspaceId: string;
  checkpointNs: string;
  checkpointId?: string;
  checkpoint_id?: string;
  priority?: 'low' | 'normal' | 'high';
  requestedBy: string;
  kind?: string;
  parentRunId?: string;
  metadata?: Record<string, unknown>;
}

export interface ApprovalResolvedPayload {
  approvalId: string;
  decision: 'approved' | 'rejected' | 'expired';
  reviewedByUserId: string;
  feedback?: string | null;
  resolvedAt: string;
}

// ── Payloads consumed by Node (produced by worker) ───────

export interface RunStartedPayload {}

export interface NodeStartedPayload {
  node: string;
}

export interface NodeCompletedPayload {
  node: string;
  resultLength?: number;
  plan?: string;
}

export interface ToolStartedPayload {
  toolName: string;
  toolCallId: string;
  node?: string;
}

export interface ToolFinishedPayload {
  toolName: string;
  toolCallId: string;
  node?: string;
  status: string;
  error?: string;
}

export interface MessageDeltaPayload {
  role: string;
  delta: string;
  sequence: number;
}

export interface ApprovalRequestedPayload {
  approvalId: string;
  actionType: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  summary: string;
  reasoning: string;
  riskLevel: string;
  requestedByAgent: string;
  expiresAt: string;
}

export interface RunCompletedPayload {
  status: 'completed';
  finalMessageId?: string;
  synthesis?: string;
  sources?: Source[];
  artifact_uri?: string;
  usage: { inputTokens?: number; outputTokens?: number };
}

export interface RunFailedPayload {
  status: 'failed';
  errorCode: string;
  retryable: boolean;
  message: string;
}

export interface RunCancelledPayload {
  status: 'cancelled';
  reason?: string;
}

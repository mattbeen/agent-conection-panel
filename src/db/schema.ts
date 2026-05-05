import {
  pgTable,
  text,
  timestamp,
  bigint,
  integer,
  boolean,
  jsonb,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const tz = { withTimezone: true, mode: 'string' as const };

// ── threads ──────────────────────────────────────────────

export const threads = pgTable(
  'threads',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    title: text('title'),
    status: text('status').notNull().default('active'),
    slackTeamId: text('slack_team_id'),
    slackChannelId: text('slack_channel_id'),
    slackThreadTs: text('slack_thread_ts'),
    slackDmThreadTs: text('slack_dm_thread_ts'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', tz).notNull().defaultNow(),
  },
  (t) => [index('threads_tenant_id_idx').on(t.tenantId)],
);

// ── runs ─────────────────────────────────────────────────

export const runs = pgTable(
  'runs',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    status: text('status').notNull().default('queued'),
    agentProfile: text('agent_profile').notNull(),
    checkpointNs: text('checkpoint_ns'),
    checkpointId: text('checkpoint_id'),
    workspaceId: text('workspace_id'),
    redoOfRunId: text('redo_of_run_id'),
    redoSourceCheckpointId: text('redo_source_checkpoint_id'),
    branchMode: text('branch_mode'),
    source: text('source').default('web'),
    slackChannelId: text('slack_channel_id'),
    slackThreadTs: text('slack_thread_ts'),
    slackTeamId: text('slack_team_id'),
    slackUserId: text('slack_user_id'),
    waitingReason: text('waiting_reason'),
    lastApprovalId: text('last_approval_id'),
    kind: text('kind').notNull().default('task'),
    parentRunId: text('parent_run_id'),
    message: text('message'),
    startedAt: timestamp('started_at', tz),
    completedAt: timestamp('completed_at', tz),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', tz).notNull().defaultNow(),
  },
  (t) => [
    index('runs_thread_id_created_at_idx').on(t.threadId, t.createdAt),
    index('runs_tenant_id_status_idx').on(t.tenantId, t.status),
  ],
);

// ── run_events ───────────────────────────────────────────

export const runEvents = pgTable(
  'run_events',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    threadId: text('thread_id').notNull(),
    eventType: text('event_type').notNull(),
    sequence: bigint('sequence', { mode: 'number' }).notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
  },
  (t) => [
    index('run_events_run_id_sequence_idx').on(t.runId, t.sequence),
    index('run_events_event_type_idx').on(t.eventType),
  ],
);

// ── approvals ────────────────────────────────────────────

export const approvals = pgTable(
  'approvals',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    threadId: text('thread_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    actionType: text('action_type').notNull(),
    toolName: text('tool_name'),
    toolInputJson: jsonb('tool_input_json'),
    summary: text('summary').notNull(),
    reasoning: text('reasoning'),
    riskLevel: text('risk_level'),
    requestedByAgent: text('requested_by_agent'),
    status: text('status').notNull().default('pending'),
    requestedAt: timestamp('requested_at', tz).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', tz),
    resolvedAt: timestamp('resolved_at', tz),
    resolvedBy: text('resolved_by'),
    feedback: text('feedback'),
    resolutionPayload: jsonb('resolution_payload'),
  },
  (t) => [index('approvals_run_id_status_idx').on(t.runId, t.status)],
);

// ── artifacts ────────────────────────────────────────────

export const artifacts = pgTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').notNull(),
    threadId: text('thread_id').notNull(),
    kind: text('kind').notNull(),
    storageUri: text('storage_uri').notNull(),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
  },
  (t) => [index('artifacts_thread_id_kind_idx').on(t.threadId, t.kind)],
);

// ── quotas ───────────────────────────────────────────────

export const quotas = pgTable('quotas', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().unique(),
  creditBalance: bigint('credit_balance', { mode: 'number' }).notNull().default(0),
  maxConcurrent: integer('max_concurrent').notNull().default(5),
  runLimit: bigint('run_limit', { mode: 'number' }).notNull().default(1000),
  tokenCap: bigint('token_cap', { mode: 'number' }).notNull().default(1000000),
  approvalLimit: integer('approval_limit').notNull().default(100),
  updatedAt: timestamp('updated_at', tz).notNull().defaultNow(),
});

// ── tenant_usage ─────────────────────────────────────────

export const tenantUsage = pgTable(
  'tenant_usage',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    period: text('period').notNull(),
    runsStarted: bigint('runs_started', { mode: 'number' }).notNull().default(0),
    tokensConsumed: bigint('tokens_consumed', { mode: 'number' }).notNull().default(0),
    creditsConsumed: bigint('credits_consumed', { mode: 'number' }).notNull().default(0),
    approvalsCreated: bigint('approvals_created', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', tz).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('tenant_usage_tenant_period_idx').on(t.tenantId, t.period)],
);

// ── channel_configs ──────────────────────────────────────

export const channelConfigs = pgTable(
  'channel_configs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    channelType: text('channel_type').notNull(),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    credentials: jsonb('credentials').notNull(),
    settings: jsonb('settings').notNull().default('{}'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', tz).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('channel_configs_tenant_type_name_idx').on(t.tenantId, t.channelType, t.name),
    index('channel_configs_tenant_idx').on(t.tenantId),
  ],
);

// ── slack_installations ──────────────────────────────────

export const slackInstallations = pgTable(
  'slack_installations',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id').notNull().unique(),
    tenantId: text('tenant_id').notNull(),
    botUserId: text('bot_user_id').notNull(),
    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token').notNull(),
    expiresAt: timestamp('expires_at', tz).notNull(),
    channelConfigId: text('channel_config_id'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', tz).notNull().defaultNow(),
  },
  (t) => [index('slack_installations_tenant_id_idx').on(t.tenantId)],
);

// ── slack_users ──────────────────────────────────────────

export const slackUsers = pgTable(
  'slack_users',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id').notNull(),
    slackUserId: text('slack_user_id').notNull(),
    userId: text('user_id').notNull(),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('slack_users_team_user_idx').on(t.teamId, t.slackUserId)],
);

// ── thread_summaries ─────────────────────────────────────

export const threadSummaries = pgTable(
  'thread_summaries',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    threadId: text('thread_id').notNull(),
    runId: text('run_id').notNull(),
    summary: text('summary').notNull(),
    tokensEstimate: integer('tokens_estimate'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
  },
  (t) => [index('thread_summaries_thread_idx').on(t.threadId, t.createdAt)],
);

// ── long_term_memories ───────────────────────────────────

export const longTermMemories = pgTable(
  'long_term_memories',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id'),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    metadata: jsonb('metadata').notNull().default('{}'),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
    lastAccessedAt: timestamp('last_accessed_at', tz),
  },
  (t) => [
    index('ltm_tenant_user_kind_idx').on(t.tenantId, t.userId, t.kind),
    uniqueIndex('ltm_unique_title_idx').on(t.tenantId, t.userId, t.kind, t.title),
  ],
);

// ── user_preferences ──────────────────────────────────────

export const userPreferences = pgTable(
  'user_preferences',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    confidence: integer('confidence'),
    status: text('status').notNull().default('active'),
    sourceRunId: text('source_run_id'),
    sourceThreadId: text('source_thread_id'),
    lastSeenAt: timestamp('last_seen_at', tz),
    createdAt: timestamp('created_at', tz).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', tz).notNull().defaultNow(),
  },
  (t) => [
    index('user_preferences_tenant_user_idx').on(t.tenantId, t.userId),
    uniqueIndex('user_preferences_tenant_user_key_idx').on(t.tenantId, t.userId, t.key),
  ],
);

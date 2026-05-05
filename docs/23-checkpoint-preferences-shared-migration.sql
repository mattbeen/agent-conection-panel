-- Shared DB migration for checkpoint lineage + user preferences.
-- Apply this in the shared migration pipeline (agent-worker repo).
-- This script is additive-only and safe to run multiple times.

-- 1) Extend runs with checkpoint/redo lineage metadata.
ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS checkpoint_id TEXT,
  ADD COLUMN IF NOT EXISTS redo_of_run_id TEXT,
  ADD COLUMN IF NOT EXISTS redo_source_checkpoint_id TEXT,
  ADD COLUMN IF NOT EXISTS branch_mode TEXT;

CREATE INDEX IF NOT EXISTS runs_checkpoint_id_idx ON runs (checkpoint_id);
CREATE INDEX IF NOT EXISTS runs_redo_of_run_id_idx ON runs (redo_of_run_id);

-- 2) Create durable user preferences read model.
CREATE TABLE IF NOT EXISTS user_preferences (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  confidence INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  source_run_id TEXT,
  source_thread_id TEXT,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS user_preferences_tenant_user_idx
  ON user_preferences (tenant_id, user_id);

CREATE UNIQUE INDEX IF NOT EXISTS user_preferences_tenant_user_key_idx
  ON user_preferences (tenant_id, user_id, key);

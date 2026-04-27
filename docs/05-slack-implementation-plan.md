# Slack Connector — Implementation Plan

## Overview

Add a Slack connector layer to the Node control plane so users can invoke agents via `/agent` slash commands and receive results back in Slack channels. The Python worker remains Slack-agnostic — all Slack logic lives in Node.

---

## Architecture

```
Slack Workspace
    │
    ├── /agent <prompt>  (slash command)
    ├── @Assistant <prompt>  (app_mention, optional)
    │
    ▼
┌──────────────────────────────────────┐
│  Node Control Plane                  │
│                                      │
│  ┌──────────────────────────┐        │
│  │  SlackModule             │        │
│  │  ├─ SlackController      │        │
│  │  │  ├─ POST /slack/commands       │
│  │  │  ├─ POST /slack/events         │
│  │  │  └─ GET  /slack/oauth/callback │
│  │  ├─ SlackSignatureGuard  │        │
│  │  ├─ SlackService         │ ◄──── Kafka consumers route here
│  │  ├─ SlackInstallationSvc │        │     when run.source = 'slack'
│  │  └─ SlackMappingService  │        │
│  └──────────────────────────┘        │
│           │                          │
│           ▼                          │
│  Existing: RunsService, KafkaProducer│
└──────────────────────────────────────┘
    │                │
    ▼                ▼
 Postgres          Kafka
    ▲                │
    │                ▼
 Python Worker (unchanged, Slack-agnostic)
```

---

## Database Changes

### New tables

#### `slack_installations`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | text | PK |
| `team_id` | text | Slack workspace ID, unique |
| `tenant_id` | text | Maps to internal tenant |
| `bot_user_id` | text | Slack bot user ID |
| `access_token` | text | Current bot token |
| `refresh_token` | text | For token rotation |
| `expires_at` | timestamptz | Token expiry |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | |

#### `slack_users`

| Column | Type | Notes |
| --- | --- | --- |
| `id` | text | PK |
| `team_id` | text | Slack workspace ID |
| `slack_user_id` | text | Slack user ID |
| `user_id` | text | Internal user ID |
| `created_at` | timestamptz | |

Unique constraint on `(team_id, slack_user_id)`.

### Existing table changes

#### `runs` — add Slack metadata columns

| Column | Type | Notes |
| --- | --- | --- |
| `source` | text | `'web'` (default), `'slack'` |
| `slack_channel_id` | text | Nullable |
| `slack_thread_ts` | text | Nullable |
| `slack_team_id` | text | Nullable |

These columns let Kafka consumers know where to post results back.

---

## Environment Variables

```
SLACK_CLIENT_ID=<from Slack app>
SLACK_CLIENT_SECRET=<from Slack app>
SLACK_SIGNING_SECRET=<from Slack app>
SLACK_REDIRECT_URI=https://<domain>/v1/agent-panel/slack/oauth/callback
```

---

## Implementation Phases

### Dependency Graph

```
Phase S1: Schema + Config
    │
    ├──────────────────┐
    ▼                  ▼
Phase S2:          Phase S3:
Signature Guard    Installation Service
+ Mapping Service  (OAuth + token rotation)
    │                  │
    └────────┬─────────┘
             ▼
         Phase S4:
         Slack Controller
         (commands, events, oauth)
             │
             ▼
         Phase S5:
         Slack Service
         (post messages to Slack)
             │
             ▼
         Phase S6:
         Consumer Integration
         (route Slack runs to SlackService)
```

| Phase | Depends On | Can Parallel With |
| --- | --- | --- |
| S1. Schema + Config | — | — |
| S2. Guard + Mapping | S1 | **S3** |
| S3. Installation Service | S1 | **S2** |
| S4. Slack Controller | S2, S3 | — |
| S5. Slack Service | S3 | — |
| S6. Consumer Integration | S4, S5 | — |

---

### Phase S1: Schema + Config

**Goal:** DB tables, Drizzle schema, env config, runs table migration.

1. Add `slack_installations` and `slack_users` to Drizzle schema (`src/db/schema.ts`)
2. Add `source`, `slack_channel_id`, `slack_thread_ts`, `slack_team_id` columns to `runs` table in Drizzle schema
3. Run SQL to add new tables and columns to existing Postgres (tables already exist, additive only)
4. Add Slack env vars to `.env` and `.env.example`
5. Install `@slack/web-api` package

**Deliverables:** Schema updated, env configured, dependency installed.

### Phase S2: Signature Guard + Mapping Service

**Goal:** Verify Slack requests, map Slack identities to internal tenants/users.

1. `src/slack/slack-signature.guard.ts` — NestJS guard that:
   - Reads `X-Slack-Signature` and `X-Slack-Request-Timestamp` headers
   - Rejects if timestamp > 5 min old
   - Computes `v0:${timestamp}:${rawBody}` HMAC-SHA256 with signing secret
   - Constant-time comparison against signature
   - Requires raw body access (configure NestJS raw body option)

2. `src/slack/slack-mapping.service.ts` — SlackMappingService:
   - `getTenantForTeam(teamId): Promise<{ tenantId: string }>` — query `slack_installations` by `team_id`, throw if not found
   - `getOrCreateUser(teamId, slackUserId): Promise<string>` — query `slack_users`, if not found create a new internal user ID and insert mapping, return `user_id`

**Deliverables:** Signature verification working, identity mapping working.

### Phase S3: Installation Service (OAuth + Token Rotation)

**Goal:** Handle OAuth install flow and keep bot tokens fresh.

1. `src/slack/slack-installation.service.ts` — SlackInstallationService:
   - `handleOAuthCallback(code)` — exchange code for tokens via `oauth.v2.access`, upsert `slack_installations`
   - `getBotToken(tenantId)` — load installation, check expiry, refresh if needed, return valid token
   - `refreshToken(installation)` — call `oauth.v2.access` with `grant_type=refresh_token`, update DB with new tokens
   - Token refresh threshold: refresh if expires within 30 minutes

**Deliverables:** OAuth install flow working, token rotation working.

### Phase S4: Slack Controller

**Goal:** HTTP endpoints for slash commands, events, and OAuth callback.

1. `src/slack/slack.controller.ts`:
   - `POST /slack/commands` — slash command handler:
     - Apply `SlackSignatureGuard`
     - Parse `application/x-www-form-urlencoded` body
     - Map `team_id` → `tenant_id`, `user_id` → internal user
     - Call `RunsService.createFromSlack(...)` (new method)
     - Respond within 3s with ephemeral ack: `{ response_type: 'ephemeral', text: '...' }`
   - `POST /slack/events` — Events API handler:
     - Apply `SlackSignatureGuard`
     - Handle `url_verification` challenge
     - Handle `app_mention` events (same flow as slash command)
     - Return `{ ok: true }`
   - `GET /slack/oauth/callback` — OAuth redirect handler:
     - Extract `code` and `state` from query
     - Call `SlackInstallationService.handleOAuthCallback(code)`
     - Redirect to success page

2. Update `RunsService` — add `createFromSlack()` method:
   - Creates thread (or reuses per-channel thread)
   - Inserts run with `source: 'slack'`, `slackChannelId`, `slackThreadTs`, `slackTeamId`
   - Publishes `run.requested` to Kafka
   - Returns `{ runId, threadId }`

3. `src/slack/slack.module.ts` — wire everything together

4. Update `src/app.module.ts` to import `SlackModule`

5. Configure raw body parsing for signature verification

**Deliverables:** Slash commands create runs, OAuth installs work.

### Phase S5: Slack Service (Post Messages)

**Goal:** Send agent results back to Slack channels.

1. `src/slack/slack.service.ts` — SlackService:
   - `postMessage(tenantId, channelId, text, threadTs?)` — get bot token, call `chat.postMessage`
   - `postRunStarted(run)` — post "Working on your request..."
   - `postRunCompleted(run, payload)` — post synthesis/final answer with sources
   - `postRunFailed(run, payload)` — post error message
   - Handle Slack API errors: rate limits (retry with backoff), `invalid_auth` (log, mark installation invalid)

**Deliverables:** Can post messages to Slack channels.

### Phase S6: Consumer Integration

**Goal:** Route Slack-originated run events to Slack instead of (or in addition to) SSE.

1. Update `ResultEventsListener` (`src/runs/result-events.listener.ts`):
   - After processing `run.completed` / `run.failed` / `run.cancelled`:
     - Load the run record
     - If `run.source === 'slack'`, call `SlackService.postRunCompleted/Failed(run, payload)`

2. Optionally update `StreamService` to also handle Slack runs (or skip SSE for Slack runs since there's no browser client).

**Deliverables:** Agent results posted back to Slack automatically.

---

## File Structure

```
src/slack/
├── slack.module.ts
├── slack.controller.ts           # /slack/commands, /slack/events, /slack/oauth/callback
├── slack.service.ts              # Post messages to Slack
├── slack-installation.service.ts # OAuth, token storage, rotation
├── slack-mapping.service.ts      # team_id/user_id → tenant_id/user_id
└── slack-signature.guard.ts      # HMAC-SHA256 request verification
```

---

## Existing Code Changes Summary

| File | Change |
| --- | --- |
| `src/db/schema.ts` | Add `slackInstallations`, `slackUsers` tables; add `source`, `slackChannelId`, `slackThreadTs`, `slackTeamId` to `runs` |
| `src/runs/runs.service.ts` | Add `createFromSlack()` method |
| `src/runs/result-events.listener.ts` | Route Slack runs to `SlackService` |
| `src/app.module.ts` | Import `SlackModule` |
| `src/main.ts` | Enable raw body parsing for signature verification |
| `.env` / `.env.example` | Add `SLACK_*` env vars |
| `package.json` | Add `@slack/web-api` dependency |

---

## Security Considerations

- Slack signing secret stored in env, never exposed
- All `/slack/*` endpoints verified via HMAC signature guard (except OAuth callback which uses `state` param for CSRF)
- Bot tokens encrypted at rest (future enhancement) or at minimum not logged
- Token rotation ensures short-lived access tokens
- Slack endpoints are `@Public()` (no JWT auth) but protected by Slack signature verification instead
- Tenant isolation maintained: `team_id` → `tenant_id` mapping enforced on every request

---

## Key Design Decisions

1. **Slack endpoints bypass JWT auth** — they use Slack's own signature verification instead. Marked `@Public()` with `SlackSignatureGuard` applied explicitly.
2. **`source` column on runs** — distinguishes web vs Slack runs so consumers know where to deliver results.
3. **Slack metadata on runs table** — `slack_channel_id`, `slack_thread_ts`, `slack_team_id` stored directly on the run for easy lookup by consumers.
4. **Token rotation on-demand** — refresh before each API call if near expiry, rather than a background job. Simpler, no scheduler needed.
5. **Worker stays Slack-agnostic** — all Slack logic in Node. Worker only sees standard run requests and emits standard events.
6. **Ephemeral ack within 3s** — slash command responds immediately, actual work happens async via Kafka.

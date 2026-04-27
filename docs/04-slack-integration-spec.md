<img src="https://r2cdn.perplexity.ai/pplx-full-logo-primary-dark%402x.png" style="height:64px;margin-right:32px"/>

# Slack Integration Development Specification (Node Control Plane)

## 1. Purpose and scope

This document specifies how to add Slack support to the existing Node.js control plane of the agent harness (NestJS + Kafka + Postgres), so that users can invoke agents from Slack via slash commands (and optionally mentions) and receive results back in Slack channels.

The Slack integration must:

- Handle OAuth v2 installation with **token rotation** (short-lived bot access tokens + refresh tokens).
- Verify and process **slash commands** (e.g. `/agent ...`).[^1]
- Optionally process **Events API** events (e.g. `app_mention`).[^2][^3]
- Map `team_id` and `user_id` from Slack to internal `tenant_id` and `user_id`.
- Create runs and publish `agent.run.requested` events into Kafka.
- Consume `run.events` / `run.results` from Kafka and post messages back to Slack using the Slack Web API.
- Keep Python workers Slack-agnostic.


## 2. High-level architecture

### 2.1 Components

- **Slack platform**
    - Workspace: `tlp-rlt9920.slack.com`.
    - App "Assistant" with:
        - Bot scopes: `commands`, `chat:write`, `chat:write.public`.
        - Slash command `/agent`.
        - OAuth v2 with token rotation enabled.[^4][^5]
- **Node control plane** (existing service)
    - Framework: NestJS + TypeScript.
    - Responsibilities: API, auth, run lifecycle, quotas, Kafka producers/consumers, SSE.
    - New Slack module to be added (this spec).
- **Python worker** (existing service)
    - Framework: Python + LangGraph.
    - Responsibilities: agent execution, tools, checkpoints, run events.
    - No direct Slack integration.
- **Kafka**
    - Topics: `agent.run.requested`, `agent.run.events`, `agent.run.results`, `agent.run.approvals`.
- **Postgres**
    - Existing tables: `tenants`, `users`, `threads`, `runs`, `run_events`, `approvals`, `artifacts`, `quotas`, `tenant_usage`.
    - New tables: `slack_installations`, `slack_users`.


### 2.2 Request and event flow

```text
User in Slack: /agent <prompt>
  ↓ (HTTPS POST, slash command)
Node /slack/commands
  - verify signature
  - map team_id → tenant_id, user_id → internal user
  - create run in Postgres
  - publish agent.run.requested to Kafka
  - respond to Slack with ephemeral "Working on it" message

Python worker consumes agent.run.requested
  - executes agent via LangGraph
  - emits agent.run.events and agent.run.results

Node Kafka consumers
  - on run.events / run.results
  - if run source = slack
      use SlackService to post messages to Slack channel/thread
```

The Python worker does not know about Slack; it only operates on runs and Kafka messages.

## 3. Slack app configuration (summary)

The Slack app should be configured via manifest with at least:

```json
{
  "display_information": {
    "name": "Assistant"
  },
  "settings": {
    "org_deploy_enabled": false,
    "socket_mode_enabled": false,
    "is_hosted": false,
    "token_rotation_enabled": true
  },
  "features": {
    "bot_user": {
      "display_name": "Assistant",
      "always_online": false
    },
    "slash_commands": [
      {
        "command": "/agent",
        "description": "Ask the Assistant agent to perform a task",
        "usage_hint": "[prompt]",
        "should_escape": false,
        "url": "https://frozen-plexiglas-reformist.ngrok-free.dev/slack/commands"
      }
    ]
  },
  "oauth_config": {
    "redirect_urls": [
      "https://frozen-plexiglas-reformist.ngrok-free.dev/slack/oauth/callback"
    ],
    "scopes": {
      "bot": [
        "commands",
        "chat:write",
        "chat:write.public"
      ]
    }
  }
}
```

Events API (optional):

- Request URL for events: `https://frozen-plexiglas-reformist.ngrok-free.dev/slack/events`.
- Subscribe to: `app_mention` events if conversational mentions are required.[^3][^2]


## 4. Environment configuration

Add the following environment variables to the Node service:

- `SLACK_CLIENT_ID` – from Slack app "Basic Information" or "OAuth \& Permissions".[^4]
- `SLACK_CLIENT_SECRET` – from Slack app.
- `SLACK_SIGNING_SECRET` – from Slack app "Basic Information".[^6]
- `SLACK_REDIRECT_URI` – `https://frozen-plexiglas-reformist.ngrok-free.dev/slack/oauth/callback` in dev; change in prod.

These must be loaded via the existing config module and injected into the Slack module.

## 5. Database schema additions

### 5.1 `slack_installations` table

Purpose: store per-workspace installation and tokens.

Columns:

- `id` (uuid, PK)
- `team_id` (text, Slack workspace ID, unique)
- `tenant_id` (text, FK to tenants.id)
- `bot_user_id` (text, Slack bot user ID)
- `access_token` (text, current bot token)
- `refresh_token` (text, refresh token)
- `expires_at` (timestamptz)
- `created_at` (timestamptz, default now)
- `updated_at` (timestamptz, default now)

Indexes:

- Unique index on `team_id`.
- Index on `tenant_id`.


### 5.2 `slack_users` table

Purpose: map Slack users to internal users.

Columns:

- `id` (uuid, PK)
- `team_id` (text, Slack workspace ID)
- `slack_user_id` (text, Slack user ID)
- `user_id` (text, FK to users.id)
- `created_at` (timestamptz, default now)

Unique constraint on `(team_id, slack_user_id)`.

### 5.3 Ownership and access

- Node is the only writer to `slack_installations` and `slack_users`.
- Both tables are tenant-scoped via `tenant_id` (for installations) and RLS rules consistent with the rest of the schema.


## 6. Node module structure

Recommended layout inside the Node project:

```text
src/
  slack/
    slack.module.ts
    slack.controller.ts       # /slack/commands, /slack/events, /slack/oauth/callback
    slack.service.ts          # post messages, threads
    slack-installation.service.ts  # OAuth, token storage, rotation
    slack-mapping.service.ts  # team_id/user_id → tenant_id/user_id
    slack-signature.guard.ts  # verify Slack signatures
    dto/
      slash-command.dto.ts
      event-envelope.dto.ts
```

`SlackModule` imports:

- `RunModule` – to create runs.
- `KafkaModule` – to publish `agent.run.requested`.
- `DbModule` – Drizzle or similar for Postgres.
- `ConfigModule` – for Slack-related env vars.


## 7. HTTP endpoints specification

### 7.1 `POST /slack/commands`

**Purpose:** handle the `/agent` slash command.

**Payload:** `application/x-www-form-urlencoded` fields defined by Slack:[^1]

- `token` (legacy verification, ignore if using signatures)
- `team_id` (`T…`)
- `team_domain`
- `user_id` (`U…`)
- `user_name`
- `channel_id` (`C…` or `D…`)
- `channel_name`
- `command` (`/agent`)
- `text` (prompt)
- `response_url`
- others (ignored)

**Steps:**

1. **Verify signature** using `SlackSignatureGuard` (section 8).
2. Parse and validate body via DTO (Zod or class-validator).
3. Use `SlackMappingService` to resolve `tenant_id` for `team_id` and internal `user_id` for `slack_user_id`.
    - If no mapping exists, default to a configured tenant or reject with an error.
4. Call `RunService.createFromSlack({ tenantId, userId, source: 'slack', channelId, prompt: text })`.
    - This creates a `runs` row with status `queued` and `source='slack'`.
5. Publish Kafka event `agent.run.requested` with Slack metadata in payload:
    - `threadId`
    - `runId`
    - `tenantId`
    - `userId`
    - Slack-specific fields: `team_id`, `channel_id`, `slack_user_id`.
6. Respond to Slack within 3 seconds with an ephemeral message:[^1]
    - HTTP 200 JSON:

```json
{
  "response_type": "ephemeral",
  "text": "Got it, starting a run for: <prompt>"
}
```


This response prevents Slack from showing a timeout error to the user.

### 7.2 `POST /slack/oauth/callback`

**Purpose:** handle OAuth v2 redirects.

**Query parameters:**

- `code` – authorization code.
- `state` – must match the one the app generated (CSRF protection).

**Steps:**

1. Validate `state` against server-side session/store.
2. Call Slack `oauth.v2.access` endpoint with:
    - `client_id`
    - `client_secret`
    - `code`
    - `redirect_uri`

as `application/x-www-form-urlencoded`.[^4]
3. Inspect response:
    - `ok`
    - `access_token` – short-lived bot token
    - `refresh_token` – refresh token
    - `expires_in` – seconds until expiry
    - `team.id` – workspace
    - `bot_user_id`
4. Determine `tenant_id` to associate with `team_id` (configuration or admin UI).
5. Upsert into `slack_installations`:
    - `team_id` ← `team.id`
    - `tenant_id`
    - `access_token`
    - `refresh_token`
    - `expires_at` = `now + expires_in`
    - `bot_user_id`
6. Redirect user to a completion page in your app (optional).

### 7.3 `POST /slack/events` (optional)

**Purpose:** handle Events API callbacks (e.g. `app_mention`).[^2][^3]

**Steps:**

1. Verify signature.
2. If body.type === `url_verification`, echo `challenge`.
3. If body.type === `event_callback`:
    - For `event.type === 'app_mention'`:
        - Extract `event.team`, `event.user`, `event.channel`, `event.text`.
        - Strip the bot mention from `text`.
        - Resolve tenant/user mappings.
        - Create run and publish `agent.run.requested` (as for slash commands).
4. Return 200 JSON `{ "ok": true }`.

## 8. Request verification (SlackSignatureGuard)

Slack sends each request with headers:[^7][^6]

- `X-Slack-Signature`
- `X-Slack-Request-Timestamp`

**Verification algorithm:**

1. Reject requests where `|now - timestamp| > 5 minutes`.
2. Compute base string: `v0:{timestamp}:{rawBody}`.
3. Compute HMAC-SHA256 over base string with the signing secret.
4. Prepend `v0=` to the hex digest.
5. Compare to `X-Slack-Signature` using constant-time comparison.

Implementation requirements:

- Use the **raw body** buffer from the HTTP request; do not use JSON-encoded or parsed form body in the HMAC calculation.[^8][^7]
- Apply this guard/middleware to `/slack/commands` and `/slack/events` routes.


## 9. Token rotation and SlackInstallationService

Slack token rotation must be supported because bot access tokens expire (e.g., every 12 hours) and must be refreshed using refresh tokens.[^5][^9][^10]

### 9.1 Responsibilities

`SlackInstallationService` should:

- Store and retrieve installation records by `tenant_id` or `team_id`.
- Provide a `getBotTokenForTenant(tenantId)` method that:
    - Loads the installation row.
    - If token is close to expiry, calls Slack token refresh.
    - Updates DB with new token, refresh token, expiry.
    - Returns fresh access token.


### 9.2 Refresh flow

Slack token refresh uses `grant_type=refresh_token`:

- Endpoint: `https://slack.com/api/oauth.v2.access` with:
    - `client_id`
    - `client_secret`
    - `grant_type=refresh_token`
    - `refresh_token=<stored refresh token>`[^10][^5]

Response includes new `access_token`, `refresh_token`, `expires_in`. The previous refresh token is invalid after use, so it must be replaced.[^10]

### 9.3 Rotation strategy

- Check token expiry before each Slack Web API call, or
- Run a scheduled task (e.g. every hour) to refresh tokens that expire within a 2-hour window.


## 10. SlackService behavior

`SlackService` is used by Kafka consumers when posting updates to Slack.

### 10.1 Responsibilities

- For a given `run` with `source='slack'` and Slack metadata:
    - Resolve `tenant_id` → `team_id` and tokens via `SlackInstallationService`.
    - Create a Slack Web API client using the current access token.
    - Post messages to `channel_id` (and thread, if used).


### 10.2 Message patterns

- On `run.requested` (optional): post an initial message like `"Starting run …"`.
- On `run.started`: optional info message.
- On `message.delta` events: either batch and periodically send partial output, or only log.
- On `run.completed`: post final answer.
- On `run.failed`: post error message.

Messages should be sent via Slack `chat.postMessage` method using the bot token.[^11][^12]

## 11. Mapping Slack identities to internal tenants/users

### 11.1 `team_id` → `tenant_id`

For development, a fixed mapping can be configured (e.g. Slack team → a single tenant). For multi-tenant, an admin UI should allow associating each Slack workspace (`team_id`) with a tenant.

`SlackMappingService` should implement:

- `getTenantIdForTeam(teamId): string` – throws if no mapping exists.


### 11.2 `slack_user_id` → `user_id`

When a slash command is received:

- Look for existing `slack_users` entry matching `(team_id, slack_user_id)`.
- If not found, either:
    - Auto-create a corresponding internal user in the tenant and store the mapping; or
    - Map all commands to a default internal user.

`SlackMappingService` should implement:

- `getOrCreateInternalUser(teamId, slackUserId): userId`.


## 12. Interaction with existing RunService

`RunService` should expose a method specifically for Slack:

- `createFromSlack({ tenantId, userId, prompt, channelId, slackThreadTs? })`.

This method should:

- Create a `threads` record if necessary (or reuse a default Slack thread per channel).
- Insert a `runs` record with:
    - `status='queued'`
    - `source='slack'`
    - Slack metadata stored in `runs` or related table (e.g., `slack_channel_id`, `slack_thread_ts`).

`SlackService` and Kafka consumers then rely on this metadata to send messages back to the correct Slack channel/thread.

## 13. Failure and error handling

- Slack signature failure: return 401 and do not process payload.
- OAuth failure: show an error page or log; do not create installation.
- Token refresh failure: log error, mark installation as invalid; respond with a friendly message in Slack if possible.
- Kafka publish failure on command: return a generic error to the user and log details.
- Slack Web API errors (rate limits, invalid_auth): log, optionally retry with backoff for transient errors.[^13][^14]

<div align="center">⁂</div>

[^1]: https://docs.slack.dev/interactivity/implementing-slash-commands

[^2]: https://docs.slack.dev/apis/events-api/

[^3]: https://api.slack.com/types/event

[^4]: https://docs.slack.dev/authentication/installing-with-oauth/

[^5]: https://docs.slack.dev/authentication/using-token-rotation/

[^6]: https://docs.slack.dev/authentication/verifying-requests-from-slack

[^7]: https://dev.to/soumyadey/verifying-requests-from-slack-the-correct-method-for-nodejs-417i

[^8]: https://stackoverflow.com/questions/64794287/how-to-verify-a-request-from-slack-events-api

[^9]: https://docs.slack.dev/tools/bolt-js/concepts/token-rotation

[^10]: https://stackoverflow.com/questions/70443454/using-a-refresh-token-to-get-a-bot-access-token-replaces-the-refresh-token

[^11]: https://docs.slack.dev/tools/python-slack-sdk/tutorial/understanding-oauth-scopes/

[^12]: https://docs.slack.dev/authentication/tokens/

[^13]: https://docs.slack.dev/reference/methods/tooling.tokens.rotate

[^14]: https://community.n8n.io/t/slack-node-token-rotation-issue/277771


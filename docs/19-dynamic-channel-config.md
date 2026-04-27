# Dynamic Channel Configuration

**Date:** 2026-04-27
**Repo:** `agent-panel`
**Goal:** Move channel credentials from `.env` to database. Support multi-app Slack, future channels (Discord, Teams, webhooks), per-tenant configuration.

---

## 1. Data Model

### `channel_configs` — per-tenant channel configuration

```sql
CREATE TABLE IF NOT EXISTS channel_configs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    channel_type TEXT NOT NULL,          -- 'slack' | 'discord' | 'teams' | 'webhook'
    name TEXT NOT NULL,                  -- human-readable: "Engineering Slack", "Support Discord"
    enabled BOOLEAN NOT NULL DEFAULT true,
    credentials JSONB NOT NULL,          -- encrypted at rest, channel-specific shape
    settings JSONB NOT NULL DEFAULT '{}', -- channel-specific settings
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT channel_configs_type_check CHECK (channel_type IN ('slack', 'discord', 'teams', 'webhook'))
);

CREATE UNIQUE INDEX idx_channel_configs_tenant_type ON channel_configs (tenant_id, channel_type, name);
CREATE INDEX idx_channel_configs_tenant ON channel_configs (tenant_id);
```

### Credentials shape per channel type

**Slack:**
```json
{
    "clientId": "123.456",
    "clientSecret": "abc...",
    "signingSecret": "def...",
    "redirectUri": "https://your-domain.com/v1/agent-panel/slack/oauth/callback"
}
```

**Discord (future):**
```json
{
    "botToken": "...",
    "applicationId": "...",
    "publicKey": "..."
}
```

**Teams (future):**
```json
{
    "appId": "...",
    "appSecret": "...",
    "tenantId": "..."
}
```

**Webhook (future):**
```json
{
    "url": "https://...",
    "secret": "...",
    "headers": {}
}
```

### Update `slack_installations` — link to channel config

```sql
ALTER TABLE slack_installations ADD COLUMN IF NOT EXISTS channel_config_id TEXT REFERENCES channel_configs(id);
```

Each Slack workspace installation is linked to the channel config that owns the app credentials.

---

## 2. Drizzle Schema

### `src/db/schema.ts`

```typescript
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

// Update slack_installations:
// Add: channelConfigId: text('channel_config_id').references(() => channelConfigs.id),
```

---

## 3. Channel Config Service

### `src/channels/channel-config.service.ts`

```typescript
@Injectable()
export class ChannelConfigService {
    constructor(@Inject(DB) private readonly db: Db) {}

    async getByTenantAndType(tenantId: string, channelType: string) {
        return this.db.select().from(schema.channelConfigs)
            .where(and(
                eq(schema.channelConfigs.tenantId, tenantId),
                eq(schema.channelConfigs.channelType, channelType),
                eq(schema.channelConfigs.enabled, true),
            ));
    }

    async getById(id: string) {
        const [config] = await this.db.select().from(schema.channelConfigs)
            .where(eq(schema.channelConfigs.id, id));
        if (!config) throw new NotFoundException(`Channel config ${id} not found`);
        return config;
    }

    async getSlackConfigByTeamId(teamId: string) {
        // Look up which channel config owns this Slack workspace
        const [installation] = await this.db.select({
            channelConfigId: schema.slackInstallations.channelConfigId,
        }).from(schema.slackInstallations)
            .where(eq(schema.slackInstallations.teamId, teamId));

        if (!installation?.channelConfigId) return null;
        return this.getById(installation.channelConfigId);
    }

    async create(tenantId: string, channelType: string, name: string,
                 credentials: Record<string, unknown>, settings?: Record<string, unknown>) {
        const [config] = await this.db.insert(schema.channelConfigs).values({
            id: crypto.randomUUID(),
            tenantId,
            channelType,
            name,
            credentials,
            settings: settings || {},
        }).returning();
        return config;
    }

    async update(id: string, tenantId: string,
                 updates: { name?: string; credentials?: Record<string, unknown>;
                            settings?: Record<string, unknown>; enabled?: boolean }) {
        const [config] = await this.db.update(schema.channelConfigs)
            .set({ ...updates, updatedAt: new Date().toISOString() })
            .where(and(eq(schema.channelConfigs.id, id), eq(schema.channelConfigs.tenantId, tenantId)))
            .returning();
        if (!config) throw new NotFoundException(`Channel config ${id} not found`);
        return config;
    }

    async delete(id: string, tenantId: string) {
        const [deleted] = await this.db.delete(schema.channelConfigs)
            .where(and(eq(schema.channelConfigs.id, id), eq(schema.channelConfigs.tenantId, tenantId)))
            .returning();
        if (!deleted) throw new NotFoundException(`Channel config ${id} not found`);
        return deleted;
    }
}
```

---

## 4. Admin API for Channel Config

### `src/channels/channel-config.controller.ts`

```typescript
@Controller('channels')
export class ChannelConfigController {
    constructor(private readonly configs: ChannelConfigService) {}

    @Get()
    list(@CurrentUser() user: JwtPayload) {
        return this.configs.getByTenantAndType(user.tenantId, undefined); // all types
    }

    @Get(':id')
    findOne(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
        return this.configs.getById(id);
        // TODO: verify tenant ownership
    }

    @Post()
    create(@CurrentUser() user: JwtPayload, @Body() body: CreateChannelConfigDto) {
        return this.configs.create(user.tenantId, body.channelType, body.name,
                                    body.credentials, body.settings);
    }

    @Patch(':id')
    update(@CurrentUser() user: JwtPayload, @Param('id') id: string,
           @Body() body: UpdateChannelConfigDto) {
        return this.configs.update(id, user.tenantId, body);
    }

    @Delete(':id')
    delete(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
        return this.configs.delete(id, user.tenantId);
    }
}
```

---

## 5. Update Slack Integration

### 5.1 `SlackInstallationService` — read credentials from DB instead of `.env`

```typescript
// Before:
constructor(config: ConfigService) {
    this.clientId = config.getOrThrow('SLACK_CLIENT_ID');
    this.clientSecret = config.getOrThrow('SLACK_CLIENT_SECRET');
}

// After:
constructor(
    private readonly channelConfigs: ChannelConfigService,
    @Inject(DB) private readonly db: Db,
) {}

async handleOAuthCallback(code: string, tenantId: string, channelConfigId: string) {
    const config = await this.channelConfigs.getById(channelConfigId);
    const creds = config.credentials as { clientId: string; clientSecret: string; redirectUri: string };

    const params = new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        code,
        redirect_uri: creds.redirectUri,
    });
    // ... rest of OAuth flow ...

    // Link installation to channel config
    await this.db.insert(schema.slackInstallations).values({
        // ... existing fields ...
        channelConfigId,
    }).onConflictDoUpdate({
        target: schema.slackInstallations.teamId,
        set: { /* ... */ channelConfigId },
    });
}

async refreshToken(installation) {
    // Get credentials from the linked channel config
    const config = await this.channelConfigs.getById(installation.channelConfigId);
    const creds = config.credentials as { clientId: string; clientSecret: string };
    // ... use creds.clientId, creds.clientSecret for refresh ...
}
```

### 5.2 `SlackSignatureGuard` — look up signing secret per request

```typescript
// Before:
constructor(config: ConfigService) {
    this.signingSecret = config.getOrThrow('SLACK_SIGNING_SECRET');
}

// After:
constructor(
    private readonly channelConfigs: ChannelConfigService,
    @Inject(DB) private readonly db: Db,
) {}

async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const timestamp = req.headers['x-slack-request-timestamp'];
    const signature = req.headers['x-slack-signature'];
    if (!timestamp || !signature) throw new UnauthorizedException('Missing Slack headers');

    // Parse body to get team_id
    const rawBody = req.rawBody?.toString();
    if (!rawBody) throw new UnauthorizedException('Missing raw body');

    let teamId: string | undefined;
    try {
        const body = JSON.parse(rawBody);
        teamId = body.team_id || body.event?.team;
    } catch {
        // URL-encoded body (slash commands)
        const params = new URLSearchParams(rawBody);
        teamId = params.get('team_id') || undefined;
    }

    if (!teamId) throw new UnauthorizedException('Cannot determine team_id');

    // Look up signing secret for this team's Slack app
    const config = await this.channelConfigs.getSlackConfigByTeamId(teamId);
    if (!config) throw new UnauthorizedException('No Slack config for this team');
    const signingSecret = (config.credentials as any).signingSecret;

    // Verify signature
    const baseString = `v0:${timestamp}:${rawBody}`;
    const hmac = createHmac('sha256', signingSecret).update(baseString).digest('hex');
    const computed = `v0=${hmac}`;

    const a = Buffer.from(computed);
    const b = Buffer.from(signature as string);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new UnauthorizedException('Invalid signature');
    }

    // Attach config to request for downstream use
    req.channelConfig = config;
    return true;
}
```

### 5.3 OAuth flow — pass `channelConfigId`

The OAuth redirect URL should include the `channelConfigId` so the callback knows which app credentials to use:

```
GET /slack/oauth/start?channelConfigId=cfg_abc123
  → redirect to Slack with that config's clientId
  → callback receives code + state (containing channelConfigId)
  → handleOAuthCallback(code, tenantId, channelConfigId)
```

---

## 6. Remove `.env` Slack Config

After migration, remove from `.env.example`:

```diff
- SLACK_CLIENT_ID=
- SLACK_CLIENT_SECRET=
- SLACK_SIGNING_SECRET=
- SLACK_REDIRECT_URI=
```

These are now per-tenant in the `channel_configs` table.

---

## 7. Credential Security

Credentials in `channel_configs.credentials` contain secrets (client_secret, signing_secret, bot tokens). Options:

**v1 (simple):** Store as plain JSONB. Rely on DB-level encryption at rest (Postgres TDE or encrypted volumes) and RLS for tenant isolation.

**v2 (better):** Encrypt the `credentials` column with an application-level key before storing:

```typescript
// On write:
const encrypted = encrypt(JSON.stringify(credentials), APP_ENCRYPTION_KEY);
await db.insert(channelConfigs).values({ credentials: encrypted });

// On read:
const decrypted = JSON.parse(decrypt(config.credentials, APP_ENCRYPTION_KEY));
```

**Recommendation:** Start with v1. Add application-level encryption when you have more than one production tenant.

---

## 8. Multi-App Slack Flow

```
Tenant A configures: Slack App "A-Bot" (clientId: A1, signingSecret: A2)
  → stored in channel_configs (tenant_id: A, channel_type: slack)
  → OAuth installs to Workspace W1 → slack_installations (teamId: W1, channelConfigId: cfg_A)

Tenant B configures: Slack App "B-Bot" (clientId: B1, signingSecret: B2)
  → stored in channel_configs (tenant_id: B, channel_type: slack)
  → OAuth installs to Workspace W2 → slack_installations (teamId: W2, channelConfigId: cfg_B)

Event from W1:
  → SlackSignatureGuard looks up team W1 → finds cfg_A → verifies with signingSecret A2
  → SlackEventsService processes with Tenant A context

Event from W2:
  → SlackSignatureGuard looks up team W2 → finds cfg_B → verifies with signingSecret B2
  → SlackEventsService processes with Tenant B context
```

---

## 9. Implementation Order

| Step | What | Effort |
|---|---|---|
| 1 | Migration: `channel_configs` table + `slack_installations.channel_config_id` | 5 min |
| 2 | Drizzle schema update | 5 min |
| 3 | `ChannelConfigService` + `ChannelConfigController` | 20 min |
| 4 | Update `SlackInstallationService` to read from DB | 15 min |
| 5 | Update `SlackSignatureGuard` to look up per-team | 15 min |
| 6 | Update OAuth flow to pass `channelConfigId` | 10 min |
| 7 | Remove Slack env vars from `.env.example` | 1 min |
| 8 | Seed initial channel config from current `.env` values (migration script) | 5 min |
| 9 | Test: two Slack apps, two tenants, both receive events | 15 min |

**Total: ~1.5 hours**

---

## 10. Future Channels

Adding Discord support:

1. Add `discord` to `channel_type` check constraint
2. Create `src/discord/` module (events, service, guard)
3. Admin creates channel config: `{channelType: "discord", credentials: {botToken: ...}}`
4. Discord module reads credentials from `ChannelConfigService`

Same pattern for Teams, webhooks, or any future channel. The `channel_configs` table is the universal config store.

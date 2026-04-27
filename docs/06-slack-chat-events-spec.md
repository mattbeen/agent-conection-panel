# Slack Chat-Style Integration Specification (`/slack/events`)

## 1. Goal

Extend the existing Node control plane to support **chat-style interactions** with the Assistant bot in Slack:

- Users can **@mention** the bot in channels (e.g. `@Assistant summarize this thread`).
- Users can optionally **DM the bot**.
- Each Slack conversation (channel + thread) maps to an internal `thread_id`.
- Every message from Slack becomes a `run` sent to the Python worker via Kafka.
- Agent responses are posted back into the same Slack channel/thread.

This document focuses on the `/slack/events` endpoint and related mapping logic.


## 2. Prerequisites in Slack app

### 2.1 Bot user

The Slack app must define a bot user:

```json
"features": {
  "bot_user": {
    "display_name": "Assistant",
    "always_online": false
  }
}
```

### 2.2 Scopes

Add the following **bot token scopes** in **OAuth & Permissions**, then reinstall the app:[web:236]

- Already present:
  - `commands`
  - `chat:write`
  - `chat:write.public`
- New scopes for chat-style interaction:
  - `app_mentions:read` – receive `@Assistant` mentions in channels.[web:301]
  - `im:history` (optional) – receive direct messages to the bot.

### 2.3 Events API

In **Event Subscriptions**:[web:197][web:300]

- Enable **Events**.
- Set **Request URL** to:

  ```text
  https://frozen-plexiglas-reformist.ngrok-free.dev/slack/events
  ```

- Slack will send a `url_verification` challenge; the Node endpoint must respond correctly (see section 4.2).[web:307]

Under **Subscribe to bot events**, add:

- `app_mention` – for `@Assistant` in channels.
- `message.im` (optional) – for incoming DMs to the bot.[web:256][web:267]


## 3. New data fields and mapping

To tie Slack conversations to internal threads, extend the schema or add a mapping table.

### 3.1 Thread Slack metadata

Add columns to `threads`:

- `slack_team_id` (text, nullable)
- `slack_channel_id` (text, nullable)
- `slack_thread_ts` (text, nullable)

Composite index:

- `UNIQUE (slack_team_id, slack_channel_id, slack_thread_ts)` – ensures a single thread per Slack conversation.

For non-Slack threads, these columns remain NULL.

### 3.2 Slack user mapping

The existing `slack_users` table:

- `team_id` – Slack workspace ID.
- `slack_user_id` – Slack user ID.
- `user_id` – internal user.
- Unique index on `(team_id, slack_user_id)`.

`SlackMappingService` will use this to map Slack `user` to internal `user_id`.


## 4. HTTP endpoint: `POST /slack/events`

### 4.1 Route definition

NestJS controller:

```ts
@Controller('slack')
export class SlackController {
  constructor(private readonly slackEvents: SlackEventsService) {}

  @Post('events')
  @UseGuards(SlackSignatureGuard)
  async handleEvents(@Req() req: Request, @Body() body: SlackEventEnvelope) {
    return this.slackEvents.handleEvents(req, body);
  }
}
```

`SlackSignatureGuard` is responsible for verifying the request (section 5).

### 4.2 URL verification

When the Request URL is first set or changed, Slack sends a **URL verification** payload:[web:197][web:307]

```json
{
  "token": "...",
  "challenge": "3eZbrw1a...",
  "type": "url_verification"
}
```

The handler must respond with:

```json
{
  "challenge": "3eZbrw1a..."
}
```

No signature guard is bypassed; the same verification logic applies.

### 4.3 Event envelope shape

According to Slack’s Events API:[web:197][web:300]

```json
{
  "token": "...",
  "team_id": "T123",
  "api_app_id": "A123",
  "type": "event_callback",
  "event": {
    "type": "app_mention",
    "user": "U456",
    "text": "<@U_BOT> summarize this thread",
    "ts": "1713251234.000100",
    "channel": "C789",
    "event_ts": "1713251234.000100",
    "thread_ts": "1713251200.000000"  // optional
  },
  "event_id": "Ev123",
  "event_time": 1713251234
}
```

DM events with `message.im` look similar but `event.type` is `message` and `channel` is an IM channel.


## 5. Request verification (SlackSignatureGuard)

Slack signs each request with `X-Slack-Signature` and `X-Slack-Request-Timestamp`.[web:265][web:276]

### 5.1 Algorithm

1. Extract headers:
   - `timestamp = req.headers['x-slack-request-timestamp']`
   - `signature = req.headers['x-slack-signature']`

2. Reject if request is older than 5 minutes (clock skew protection).

3. Build base string:

   ```text
   v0:{timestamp}:{raw_body}
   ```

4. Compute HMAC-SHA256 using `SLACK_SIGNING_SECRET`:

   ```text
   my_sig = 'v0=' + hex(hmac_sha256(signing_secret, base_string))
   ```

5. Compare `my_sig` and `signature` using constant-time comparison.

6. If mismatch, return 401.

Important: use the **raw request body** (byte string), not the parsed JSON.[web:257][web:262][web:280]


## 6. DTOs / TypeScript interfaces

```ts
// src/slack/dto/slack-events.dto.ts

export type SlackEventType = 'url_verification' | 'event_callback';

export interface SlackEventEnvelope {
  token?: string;
  team_id?: string;
  api_app_id?: string;
  type: SlackEventType;
  event?: SlackAppMentionEvent | SlackMessageEvent;
  event_id?: string;
  event_time?: number;
  challenge?: string;
}

export interface SlackAppMentionEvent {
  type: 'app_mention';
  user: string;
  text: string;
  ts: string;
  channel: string;
  event_ts: string;
  thread_ts?: string;
}

export interface SlackMessageEvent {
  type: 'message';
  user: string;
  text: string;
  ts: string;
  channel: string;
  event_ts: string;
  thread_ts?: string;
}
```


## 7. SlackEventsService behavior

`SlackEventsService` coordinates mapping and run creation.

### 7.1 Responsibilities

- Handle URL verification.
- Dispatch to handlers for `app_mention` and `message` (DM).
- Map Slack IDs to internal `tenant_id`, `user_id`, and `thread_id`.
- Create runs via `RunService.createFromSlack`.
- Publish `agent.run.requested` events via Kafka.

### 7.2 Service outline

```ts
@Injectable()
export class SlackEventsService {
  constructor(
    private readonly mapping: SlackMappingService,
    private readonly runs: RunService,
    private readonly kafka: KafkaProducerService,
  ) {}

  async handleEvents(req: Request, body: SlackEventEnvelope) {
    if (body.type === 'url_verification') {
      return { challenge: body.challenge };
    }

    if (body.type !== 'event_callback' || !body.event) {
      return { ok: true };
    }

    const event = body.event as SlackAppMentionEvent | SlackMessageEvent;

    if (event.type === 'app_mention') {
      await this.handleAppMention(body, event);
    } else if (event.type === 'message') {
      await this.handleDirectMessage(body, event);
    }

    return { ok: true };
  }

  private async handleAppMention(envelope: SlackEventEnvelope, event: SlackAppMentionEvent) {
    const teamId = envelope.team_id!;
    const slackUserId = event.user;
    const channelId = event.channel;
    const threadTs = event.thread_ts ?? event.ts;

    const prompt = this.stripBotMention(event.text);

    const tenantId = await this.mapping.getTenantIdForTeam(teamId);
    const userId = await this.mapping.getOrCreateInternalUser(teamId, slackUserId);

    const threadId = await this.mapping.getOrCreateThreadForSlackConversation({
      tenantId,
      teamId,
      channelId,
      threadTs,
    });

    const run = await this.runs.createFromSlack({
      tenantId,
      userId,
      threadId,
      source: 'slack',
      prompt,
      slack: {
        teamId,
        channelId,
        threadTs,
        slackUserId,
      },
    });

    await this.kafka.publishRunRequested({
      runId: run.id,
      threadId,
      tenantId,
      userId,
      source: 'slack',
      slack: {
        teamId,
        channelId,
        threadTs,
        slackUserId,
      },
    });
  }

  private async handleDirectMessage(envelope: SlackEventEnvelope, event: SlackMessageEvent) {
    const teamId = envelope.team_id!;
    const slackUserId = event.user;
    const channelId = event.channel;
    const threadTs = event.thread_ts ?? event.ts;

    const prompt = event.text;

    const tenantId = await this.mapping.getTenantIdForTeam(teamId);
    const userId = await this.mapping.getOrCreateInternalUser(teamId, slackUserId);

    const threadId = await this.mapping.getOrCreateThreadForSlackConversation({
      tenantId,
      teamId,
      channelId,
      threadTs,
    });

    const run = await this.runs.createFromSlack({
      tenantId,
      userId,
      threadId,
      source: 'slack',
      prompt,
      slack: {
        teamId,
        channelId,
        threadTs,
        slackUserId,
      },
    });

    await this.kafka.publishRunRequested({
      runId: run.id,
      threadId,
      tenantId,
      userId,
      source: 'slack',
      slack: {
        teamId,
        channelId,
        threadTs,
        slackUserId,
      },
    });
  }

  private stripBotMention(text: string): string {
    // "<@U_BOT> summarize this" → "summarize this"[web:297][web:299]
    return text.replace(/<@[^>]+>\s*/g, '').trim();
  }
}
```


## 8. SlackMappingService contract

`SlackMappingService` centralizes Slack → internal ID mappings.

### 8.1 Interface

```ts
export interface SlackThreadMappingInput {
  tenantId: string;
  teamId: string;
  channelId: string;
  threadTs: string;
}

@Injectable()
export class SlackMappingService {
  async getTenantIdForTeam(teamId: string): Promise<string> {
    // Look up slack_installations by team_id and return tenant_id
  }

  async getOrCreateInternalUser(teamId: string, slackUserId: string): Promise<string> {
    // Look up slack_users; create a mapping or use a default internal user
  }

  async getOrCreateThreadForSlackConversation(input: SlackThreadMappingInput): Promise<string> {
    // Look up threads where
    //   slack_team_id = input.teamId AND
    //   slack_channel_id = input.channelId AND
    //   slack_thread_ts = input.threadTs
    // If none, create a new thread row with these fields and return its id.
  }
}
```

### 8.2 Behavior notes

- `getTenantIdForTeam` should throw or return a clear error if no mapping exists (e.g., Slack workspace not bound to any tenant).
- `getOrCreateInternalUser` can initially map all Slack users to a single internal user; later you can implement per-user mapping.
- `getOrCreateThreadForSlackConversation` ensures that all messages from the same Slack conversation (same channel + thread_ts) map to the same internal thread.


## 9. Interaction with run lifecycle and Kafka

Once `SlackEventsService` creates a run and publishes `agent.run.requested`:

- Python worker executes the agent.
- Worker emits `agent.run.events` / `agent.run.results` with run status and content.
- Existing Node Kafka consumers detect `run.source === 'slack'` and use `SlackService` to post messages to:
  - `channel: slack_channel_id`
  - `thread_ts: slack_thread_ts` (for threaded replies).

This closes the loop and makes the bot feel "chatable" in Slack.


## 10. Testing checklist

- **URL verification**: Slack marks Request URL as verified.
- **app_mention**: typing `@Assistant hello` in a channel triggers a run.
- **DM (if enabled)**: DM to Assistant triggers a run.
- **Threading**: replies from the agent appear as threaded replies to the originating message.
- **Error paths**: invalid signatures rejected; missing team mapping logged and skipped.


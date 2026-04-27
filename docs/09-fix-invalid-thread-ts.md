# Fix — Slack `invalid_thread_ts` Error

**Date:** 2026-04-17
**Severity:** 🔴 High — all Slack replies fail for non-threaded messages
**Repo:** `agent-panel`
**Error:** `0 is not a valid thread_ts` / `An API error occurred: invalid_thread_ts`

---

## Root Cause

When a user @mentions the bot in a channel (not inside a thread), `event.thread_ts` is `undefined`. The code falls back to placeholder strings:

```typescript
// slack-events.service.ts
await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? 'main', prompt);
```

This `'main'` (or `'dm'` for DMs) is stored in the `runs` table as `slackThreadTs`.

The ack message correctly filters it out:
```typescript
slackThreadTs: threadTs === 'main' || threadTs === 'dm' ? null : threadTs
```

But the run record in the DB still has `slackThreadTs: 'main'`. When the result listener reads the run and calls `slack.reply()`, it passes `'main'` as `thread_ts` to the Slack API → Slack rejects it.

```
slack-events.service stores: slackThreadTs = 'main'
                                    ↓
DB: runs.slack_thread_ts = 'main'
                                    ↓
result-events.listener reads run from DB
                                    ↓
slack.service.reply() → postMessage(channel, text, 'main')
                                    ↓
Slack API: "invalid_thread_ts"
```

---

## Fix

### Change 1 — Validate `thread_ts` before passing to Slack API

**File:** `src/slack/slack.service.ts`

A valid Slack `thread_ts` is always `digits.digits` (e.g., `"1713363619.123456"`). Filter everything else.

In the `reply` method:

```typescript
async reply(run: {
    threadId: string;
    slackTeamId: string | null;
    slackChannelId: string | null;
    slackThreadTs: string | null;
    slackUserId: string | null;
}, text: string) {
    if (!run.slackTeamId) return;

    const threadTs = run.slackThreadTs && /^\d+\.\d+$/.test(run.slackThreadTs)
        ? run.slackThreadTs
        : undefined;

    const isChannel = run.slackChannelId?.startsWith('C') || run.slackChannelId?.startsWith('G');

    if (isChannel && run.slackChannelId) {
        await this.postMessage(run.slackTeamId, run.slackChannelId, text, threadTs);
    } else if (run.slackUserId) {
        await this.sendDm(run.slackTeamId, run.slackUserId, text);
    }
}
```

In the `uploadArtifact` method, same validation:

```typescript
// Before:
if (run.slackThreadTs) uploadArgs.thread_ts = run.slackThreadTs;

// After:
if (run.slackThreadTs && /^\d+\.\d+$/.test(run.slackThreadTs)) {
    uploadArgs.thread_ts = run.slackThreadTs;
}
```

### Change 2 — Store `null` instead of placeholder strings

**File:** `src/slack/slack-events.service.ts`

Don't store `'main'` or `'dm'` — store `null` when there's no thread:

```typescript
// Before:
private async handleMention(teamId: string, event: SlackAppMentionEvent) {
    const prompt = event.text.replace(/<@[^>]+>\s*/g, '').trim();
    if (!prompt) return;
    await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? 'main', prompt);
}

private async handleDM(teamId: string, event: SlackMessageEvent) {
    if (event.bot_id || !event.text) return;
    await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? 'dm', event.text);
}

// After:
private async handleMention(teamId: string, event: SlackAppMentionEvent) {
    const prompt = event.text.replace(/<@[^>]+>\s*/g, '').trim();
    if (!prompt) return;
    await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? null, prompt);
}

private async handleDM(teamId: string, event: SlackMessageEvent) {
    if (event.bot_id || !event.text) return;
    await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? null, event.text);
}
```

Update `createRun` signature to accept `null`:

```typescript
private async createRun(
    teamId: string,
    slackUserId: string,
    channelId: string,
    threadTs: string | null,
    prompt: string,
) {
```

Update the ack call (no longer needs the `'main'`/`'dm'` filter):

```typescript
await this.slack.ack(
    { slackTeamId: teamId, slackChannelId: channelId, slackThreadTs: threadTs, slackUserId },
    prompt,
);
```

### Change 3 — Update thread mapping to handle `null`

**File:** `src/slack/slack-mapping.service.ts`

`getOrCreateThread` uses `threadTs` as a lookup key. With `null`, use the message `ts` (the message's own timestamp) as the thread identifier for non-threaded messages:

```typescript
async getOrCreateThread(opts: {
    tenantId: string;
    userId: string;
    teamId: string;
    channelId: string;
    threadTs: string | null;
    messageTs: string;
}): Promise<string> {
    const lookupTs = opts.threadTs ?? opts.messageTs;

    const [existing] = await this.db
        .select({ id: schema.threads.id })
        .from(schema.threads)
        .where(
            and(
                eq(schema.threads.slackTeamId, opts.teamId),
                eq(schema.threads.slackChannelId, opts.channelId),
                eq(schema.threads.slackThreadTs, lookupTs),
            ),
        );
    if (existing) return existing.id;

    const id = `thread_${crypto.randomUUID()}`;
    await this.db.insert(schema.threads).values({
        id,
        tenantId: opts.tenantId,
        userId: opts.userId,
        slackTeamId: opts.teamId,
        slackChannelId: opts.channelId,
        slackThreadTs: lookupTs,
    });
    return id;
}
```

Pass `messageTs` from the event handler:

```typescript
const threadId = await this.mapping.getOrCreateThread({
    tenantId,
    userId,
    teamId,
    channelId,
    threadTs,
    messageTs: event.ts,  // the message's own timestamp
});
```

This way:
- Threaded replies: `threadTs` is the parent's `ts` → replies go in the thread ✅
- Non-threaded mentions: `threadTs` is `null`, `messageTs` is the mention's `ts` → stored for future thread mapping, but `slackThreadTs` on the run is `null` → reply posts to channel without threading ✅

---

## Verification

```
1. @mention the bot in a channel (not in a thread)
   Expected: bot replies in the channel (no thread), no error

2. @mention the bot inside a thread
   Expected: bot replies in the same thread

3. DM the bot
   Expected: bot replies in the DM conversation

4. Check worker logs — no "invalid_thread_ts" errors
```

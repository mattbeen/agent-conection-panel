# Fix — PDF Request Returns Both Full Text and File

**Date:** 2026-04-21
**Severity:** 🟡 Medium — functional but poor UX
**Repo:** `agent-panel`
**Symptom:** When user asks for a PDF, Slack shows the entire analysis as text AND the PDF file. Should only show the file.

---

## Root Cause

`postRunCompleted` always posts the full synthesis text, then uploads the artifact:

```typescript
await this.reply(run, text);           // full wall of text
if (payload.artifact_uri) {
    await this.uploadArtifact(run, ...); // then the file
}
```

---

## Fix

**File:** `src/slack/slack.service.ts` — replace `postRunCompleted`:

```typescript
async postRunCompleted(
    run: { threadId: string; slackTeamId: string | null; slackChannelId: string | null; slackThreadTs: string | null; slackUserId: string | null },
    payload: any,
) {
    if (payload.artifact_uri) {
        await this.reply(run, '✅ Your report is ready.');
        await this.uploadArtifact(run, payload.artifact_uri);
    } else {
        let text = payload.synthesis || 'Run completed.';
        if (payload.sources?.length) {
            text += '\n\n*Sources:*\n';
            for (const s of payload.sources) {
                text += `• <${s.url}|${s.title}>\n`;
            }
        }
        await this.reply(run, text);
    }
}
```

---

## Verification

```
"Analyze Tesla stock" → Slack shows full analysis text ✅
"Give me a PDF report" → Slack shows "✅ Your report is ready." + PDF attachment ✅
```

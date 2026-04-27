# Slack Integration — Fix & Verification Runbook

**Date:** 2026-04-20
**Scope:** Both repos — ordered fixes to get Slack working end-to-end
**Prerequisite:** Infrastructure running (`docker compose up -d` with postgres, kafka, minio)

---

## Step 1 — Fix `invalid_thread_ts` (agent-panel)

**Doc ref:** 09
**Status:** Code change required

### 1.1 `src/slack/slack.service.ts` — validate thread_ts before Slack API

In the `reply` method, replace the `threadTs` assignment:

```typescript
// Before:
const isChannel = run.slackChannelId?.startsWith('C') || run.slackChannelId?.startsWith('G');

// After:
const threadTs = run.slackThreadTs && /^\d+\.\d+$/.test(run.slackThreadTs)
    ? run.slackThreadTs
    : undefined;

const isChannel = run.slackChannelId?.startsWith('C') || run.slackChannelId?.startsWith('G');

if (isChannel && run.slackChannelId) {
    await this.postMessage(run.slackTeamId, run.slackChannelId, text, threadTs);
```

In the `uploadArtifact` method:

```typescript
// Before:
if (run.slackThreadTs) uploadArgs.thread_ts = run.slackThreadTs;

// After:
if (run.slackThreadTs && /^\d+\.\d+$/.test(run.slackThreadTs)) {
    uploadArgs.thread_ts = run.slackThreadTs;
}
```

### 1.2 `src/slack/slack-events.service.ts` — store null instead of placeholders

```typescript
// Before:
await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? 'main', prompt);

// After:
await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? null, prompt);
```

Same for `handleDM`:

```typescript
// Before:
await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? 'dm', event.text);

// After:
await this.createRun(teamId, event.user, event.channel, event.thread_ts ?? null, event.text);
```

Update `createRun` parameter type:

```typescript
private async createRun(
    teamId: string, slackUserId: string, channelId: string,
    threadTs: string | null,  // was string
    prompt: string,
)
```

Update the ack call:

```typescript
await this.slack.ack(
    { slackTeamId: teamId, slackChannelId: channelId, slackThreadTs: threadTs, slackUserId },
    prompt,
);
```

### 1.3 Verify

```
@mention bot in channel (not in thread) → bot replies in channel, no error
@mention bot in thread → bot replies in same thread
```

---

## Step 2 — Fix supervisor duplicate prompt (agent-worker)

**Doc ref:** 17
**Status:** Code change required

### 2.1 `skills/supervisor.md` — replace entire file

```markdown
You are a supervisor agent. Analyze the user's request and produce a brief plan for the available agents to follow.

You have access to a date tool. ALWAYS call get_current_date first to know today's date, then use it to provide time-aware instructions.

Output your plan as a clear, concise instruction covering:
- Today's date for context
- What the research agent should search for
- What financial data the financial agent should retrieve
- What code the coding agent should write (if applicable)
- What URLs the browsing agent should visit (if applicable)
- Any specific focus areas or comparisons needed

Important: The agents must NOT provide investment recommendations or advice. They should only present factual data and analysis.

After your plan, output a SINGLE JSON block:

\`\`\`json
{"agents": ["research_agent", "financial_agent"], "output_format": "markdown"}
\`\`\`

Rules for agents:
- Use "research_agent" for web search, news, general information
- Use "financial_agent" for stock prices, financial statements, statistics
- Use "coding_agent" for computation, data processing, calculations, simulations
- Use "browsing_agent" for scraping specific URLs or pages with dynamic content
- Use multiple agents in parallel when needed
- For purely factual/non-financial questions, use only "research_agent"
- coding_agent requires human approval before code execution

Rules for output_format:
- Default is "markdown" (no document generation)
- Set to "pdf" when user asks for a PDF report
- Set to "docx" when user asks for a Word document
- Set to "xlsx" when user asks for an Excel spreadsheet
- Set to "csv" when user asks for CSV data

Rules for format-only follow-ups (e.g., "export that as PDF"):
- Set agents to [] (empty — no new research needed)
- Set output_format to the requested format
- The previous analysis is already in conversation history
```

### 2.2 Verify

```bash
uv run python scripts/test_run.py "Analyze Tesla stock and give me a PDF report"
# Watch logs — supervisor should output: {"agents": [...], "output_format": "pdf"}
```

---

## Step 3 — Clean stale checkpoints (agent-worker)

**Doc ref:** 22
**Status:** DB cleanup, no code change

### 3.1 Delete corrupted checkpoints

```bash
# Connect to postgres
docker compose exec postgres psql -U postgres agent_worker

# Delete checkpoints with broken synthesis (disclaimer-only)
DELETE FROM checkpoint_writes WHERE thread_id IN (
    SELECT DISTINCT thread_id FROM checkpoints
    WHERE length(checkpoint::jsonb->'channel_values'->>'synthesis_result') < 500
    AND checkpoint::jsonb->'channel_values'->>'synthesis_result' LIKE '%Disclaimer%'
);

DELETE FROM checkpoint_blobs WHERE thread_id IN (
    SELECT DISTINCT thread_id FROM checkpoints
    WHERE length(checkpoint::jsonb->'channel_values'->>'synthesis_result') < 500
    AND checkpoint::jsonb->'channel_values'->>'synthesis_result' LIKE '%Disclaimer%'
);

DELETE FROM checkpoints
WHERE length(checkpoint::jsonb->'channel_values'->>'synthesis_result') < 500
AND checkpoint::jsonb->'channel_values'->>'synthesis_result' LIKE '%Disclaimer%';
```

### 3.2 Verify

Start a new conversation (don't reuse old thread IDs):

```bash
uv run python scripts/test_run.py "Analyze Apple stock"
# Should produce full analysis, not just disclaimer
```

---

## Step 4 — Build browser sandbox image (agent-worker)

**Status:** Docker build required

### 4.1 Build

```bash
cd /Users/ai/Documents/agent-worker
docker build -t agent-sandbox-browser:latest -f sandbox/Dockerfile.browser ./sandbox
```

This takes ~5 minutes (downloads Chromium).

### 4.2 Verify

```bash
docker images | grep agent-sandbox
# Should show both:
# agent-sandbox          latest    ...
# agent-sandbox-browser  latest    ...
```

---

## Step 5 — End-to-end PDF test (both repos)

### 5.1 Start both services

```bash
# Terminal 1 — worker
cd /Users/ai/Documents/agent-worker
uv run uvicorn app.api.main:create_app --factory --reload

# Terminal 2 — panel
cd /Users/ai/Documents/agent-panel
npm run start:dev
```

### 5.2 Test via Slack

```
@Agent Analyze Tesla stock and give me a PDF report
```

Expected event sequence in worker logs:

```
run_started
node.started: compact
node.started: supervisor          → plan includes output_format: "pdf"
node.started: research_agent
node.started: financial_agent
node.completed: research_agent    → resultLength > 0
node.completed: financial_agent   → resultLength > 0
node.started: evaluator
node.completed: evaluator         → pass: true
node.started: synthesis_agent
node.completed: synthesis_agent   → resultLength > 500 (not just disclaimer)
node.started: doc_agent
tool.started: generate_pdf
tool.finished: generate_pdf       → status: success
node.completed: doc_agent         → artifact_uri: http://localhost:9000/...
run_completed
```

Expected in panel logs:

```
Posting Slack result for run run_xxx
Uploaded artifact Tesla_stock.pdf to Slack
```

Expected in Slack:

```
✅ Full analysis text with tables and data
📎 Tesla_stock.pdf (attached file)
```

### 5.3 Test format-only follow-up

In the same Slack thread:

```
Export that as Excel
```

Expected:
- Supervisor: `agents: [], output_format: "xlsx"`
- Synthesis: reused (no LLM call)
- Doc agent: `generate_xlsx` → uploads to MinIO
- Slack: XLSX file attached

---

## Step 6 — Test multi-turn conversation

In the same Slack thread:

```
Now compare with Microsoft
```

Expected:
- Supervisor: `agents: ["research_agent", "financial_agent"], output_format: "markdown"`
- Research + financial run with new data
- Synthesis: new comparison analysis (LLM call, not reused)
- Slack: comparison text reply

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `invalid_thread_ts` error in panel logs | Step 1 not applied | Apply thread_ts validation |
| Supervisor doesn't output `output_format` | Step 2 not applied (duplicate prompt) | Replace supervisor.md |
| Synthesis shows only disclaimer | Old checkpoint or parallel overwrite | Step 3 (clean checkpoints) + verify docs 19/20 applied |
| `doc_agent` never runs | `output_format` always "markdown" | Check supervisor JSON output in logs |
| `generate_pdf` fails | WeasyPrint not installed or missing system libs | `brew install pango` on macOS |
| MinIO upload fails | Bucket doesn't exist or wrong credentials | Check `.env` S3 settings, create bucket at localhost:9001 |
| Slack doesn't receive file | `artifact_uri` is empty or panel can't reach MinIO | Check `S3_ENDPOINT_URL` in panel's `.env` |
| `browsing_agent` fails | Docker image not built | Step 4 |
| Run parks forever (waiting_approval) | `APPROVAL_REQUIRED_TOOLS` not empty | Verify it's `set()` in `approvals.py` |

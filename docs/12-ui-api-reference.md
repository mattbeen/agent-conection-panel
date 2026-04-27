# UI Integration — API Reference

**Date:** 2026-04-20 (updated)
**Repo:** `agent-panel`
**Audience:** Frontend/UI developers building a web chat interface

---

## Base URL

```
http://localhost:5000/v1/agent-panel
```

All endpoints except auth, health, and metrics require:
```
Authorization: Bearer <access_token>
```

---

## Authentication

### `POST /auth/login`

No auth required. Get access + refresh tokens.

```json
// Request
{ "userId": "user_123", "tenantId": "tenant_dev" }

// Response 201
{
  "accessToken": "eyJhbG...",
  "refreshToken": "eyJhbG...",
  "expiresIn": 900
}
```

Access tokens expire in 15 minutes. Use refresh to get a new one.

### `POST /auth/refresh`

No auth required.

```json
// Request
{ "refreshToken": "eyJhbG..." }

// Response 200
{ "accessToken": "eyJhbG...", "expiresIn": 900 }
```

---

## Threads (Conversations)

### `GET /threads`

List user's active threads, most recent first (max 50).

```json
// Response 200
[
  {
    "id": "thread_abc123",
    "tenantId": "tenant_dev",
    "userId": "user_123",
    "title": "Tesla Analysis",
    "status": "active",
    "slackTeamId": null,
    "slackChannelId": null,
    "slackThreadTs": null,
    "slackDmThreadTs": null,
    "createdAt": "2026-04-20T10:00:00Z",
    "updatedAt": "2026-04-20T10:05:00Z"
  }
]
```

### `POST /threads`

Create a new conversation thread.

```json
// Request
{ "title": "Tesla Analysis" }  // title is optional

// Response 201
{
  "id": "thread_abc123",
  "tenantId": "tenant_dev",
  "userId": "user_123",
  "title": "Tesla Analysis",
  "status": "active",
  "createdAt": "2026-04-20T10:00:00Z",
  "updatedAt": "2026-04-20T10:00:00Z"
}
```

### `GET /threads/:threadId`

Get thread details.

```json
// Response 200
{ "id": "thread_abc123", "title": "Tesla Analysis", "status": "active", ... }
```

### `GET /threads/:threadId/messages`

Get full conversation history for a thread. Returns user/assistant message pairs, ordered chronologically. Excludes reflection runs.

```json
// Response 200
{
  "threadId": "thread_abc123",
  "messages": [
    {
      "role": "user",
      "content": "Analyze Tesla stock performance",
      "runId": "run_001",
      "createdAt": "2026-04-21T10:00:00Z"
    },
    {
      "role": "assistant",
      "content": "# Tesla Stock Analysis\n\nTesla's revenue grew 12%...",
      "runId": "run_001",
      "artifactUri": null,
      "sources": [
        { "id": "src-ddg-1", "title": "Tesla Q4 Results", "url": "https://..." }
      ],
      "createdAt": "2026-04-21T10:00:45Z"
    },
    {
      "role": "user",
      "content": "Give me a PDF report",
      "runId": "run_002",
      "createdAt": "2026-04-21T10:01:00Z"
    },
    {
      "role": "assistant",
      "content": "✅ Your report is ready.",
      "runId": "run_002",
      "artifactUri": "s3://agent-artifacts/ws_thread_.../report.pdf",
      "sources": [],
      "createdAt": "2026-04-21T10:01:30Z"
    }
  ]
}
```

**Message roles:**
- `user` — the original prompt (stored on the run record)
- `assistant` — synthesis text, or "✅ Your report is ready." if artifact present

**Run status handling:**
- `completed` — shows synthesis or artifact message
- `failed` — shows `"Error: <errorMessage>"`
- `queued` / `running` / `waiting_approval` — `content: null` with `status` field

### `PATCH /threads/:threadId`

Rename a thread (display name only, does not affect internal ID).

```json
// Request
{ "title": "Tesla vs Microsoft Comparison" }

// Response 200
{ "id": "thread_abc123", "title": "Tesla vs Microsoft Comparison", ... }
```

### `DELETE /threads/:threadId`

Soft delete — archives the thread. It disappears from `GET /threads` but data is preserved.

```json
// Response 200
{ "id": "thread_abc123", "status": "archived", ... }
```

---

## Messages & Runs

### `POST /threads/:threadId/messages`

Send a message (creates a run). Returns immediately — the run executes asynchronously via Kafka.

```json
// Request
{
  "message": "Analyze Tesla stock performance",
  "agentProfile": "research-agent",
  "metadata": { "source": "web" }
}

// Response 202
{
  "runId": "run_xyz789",
  "threadId": "thread_abc123",
  "status": "queued"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `message` | string | Yes | Non-empty |
| `agentProfile` | string | Yes | `"code-agent"` or `"research-agent"` |
| `metadata` | object | No | Arbitrary key-value pairs |

### `GET /runs/:runId`

Get run status and details.

```json
// Response 200
{
  "id": "run_xyz789",
  "threadId": "thread_abc123",
  "tenantId": "tenant_dev",
  "userId": "user_123",
  "status": "completed",
  "agentProfile": "research-agent",
  "source": "web",
  "kind": "task",
  "parentRunId": null,
  "waitingReason": null,
  "lastApprovalId": null,
  "startedAt": "2026-04-20T10:00:01Z",
  "completedAt": "2026-04-20T10:00:45Z",
  "errorCode": null,
  "errorMessage": null,
  "createdAt": "2026-04-20T10:00:00Z",
  "updatedAt": "2026-04-20T10:00:45Z"
}
```

**Run statuses:**

| Status | Meaning |
|---|---|
| `queued` | Waiting for worker to pick up |
| `running` | Agent is executing |
| `waiting_approval` | Paused — needs human approval |
| `cancelling` | Cancel requested, waiting for worker to stop |
| `completed` | Finished successfully |
| `failed` | Finished with error |
| `cancelled` | Cancelled by user |

**Run kinds:**

| Kind | Meaning |
|---|---|
| `task` | Normal user-initiated run |
| `reflection` | System-spawned memory/summary run (auto-created after task completion) |

### `GET /runs/:runId/events?afterSequence=0`

Get historical run events. Use `afterSequence` for pagination.

```json
// Response 200
[
  {
    "id": "evt_1",
    "runId": "run_xyz789",
    "threadId": "thread_abc123",
    "eventType": "run.started",
    "sequence": 1,
    "payload": {},
    "createdAt": "2026-04-20T10:00:01Z"
  },
  {
    "id": "evt_15",
    "runId": "run_xyz789",
    "threadId": "thread_abc123",
    "eventType": "run.completed",
    "sequence": 15,
    "payload": {
      "status": "completed",
      "synthesis": "# Tesla Stock Analysis\n\nTesla's revenue grew 12%...",
      "sources": [
        { "id": "src-ddg-1", "title": "Tesla Q4 Results", "url": "https://...", "provider": "duckduckgo" }
      ],
      "artifact_uri": "s3://agent-artifacts/ws_thread_.../report.pdf",
      "usage": {}
    },
    "createdAt": "2026-04-20T10:00:45Z"
  }
]
```

### `GET /runs/:runId/stream`

SSE (Server-Sent Events) for real-time updates. **Preferred over polling.**

```
GET /runs/:runId/stream
Accept: text/event-stream
Authorization: Bearer <token>
```

**Event format:**

```
event: <eventType>
id: <sequence>
data: <json>
```

**Event types:**

| Event | Data | UI Action |
|---|---|---|
| `run.started` | `{}` | Show loading spinner |
| `node.started` | `{ "node": "supervisor" }` | Show "Planning..." |
| `node.completed` | `{ "node": "research_agent", "resultLength": 4523 }` | Update progress |
| `tool.started` | `{ "toolName": "search_web", "toolCallId": "call_123", "node": "research_agent" }` | Show "Searching..." |
| `tool.finished` | `{ "toolName": "search_web", "toolCallId": "call_123", "node": "research_agent", "status": "success" }` | Hide tool indicator |
| `message.delta` | `{ "role": "assistant", "delta": "chunk of text", "sequence": 12 }` | Append to chat bubble |
| `approval.requested` | `{ "approvalId": "appr_1", "toolName": "execute_python", "summary": "Run code", "riskLevel": "medium" }` | Show approval dialog |
| `run.completed` | `{ "status": "completed", "synthesis": "...", "sources": [...], "artifact_uri": "s3://..." }` | Render final answer, stream closes |
| `run.failed` | `{ "status": "failed", "errorCode": "TOOL_TIMEOUT", "message": "..." }` | Show error, stream closes |
| `run.cancelled` | `{ "status": "cancelled" }` | Show cancelled state, stream closes |
| `shutdown` | `{ "reason": "server_shutdown" }` | Reconnect after delay |

**Reconnection:** Set `Last-Event-ID` header to the last `id` received. The server replays missed events from DB, then switches to live.

**Heartbeat:** `:heartbeat` comment sent every 15 seconds.

**Terminal runs:** If the run is already completed/failed/cancelled when you connect, the server sends one final status event and closes.

### `POST /runs/:runId/cancel`

Cancel a running or queued run. Cancellation is cooperative.

```json
// Response 200
{ "status": "cancelling" }
// or (if still queued)
{ "status": "cancelled" }
```

### `GET /runs/:runId/artifact`

Download the generated document (PDF, DOCX, XLSX, CSV). Proxies from MinIO/S3.

```
GET /runs/:runId/artifact
Authorization: Bearer <token>

Response: binary file
Content-Type: application/pdf (or appropriate type)
Content-Disposition: attachment; filename="report.pdf"
```

Returns 404 if no artifact exists for the run.

---

## Approvals (Human-in-the-Loop)

### `GET /approvals`

List pending approvals for the tenant.

```json
// Response 200
[
  {
    "id": "appr_abc",
    "runId": "run_xyz789",
    "threadId": "thread_abc123",
    "tenantId": "tenant_dev",
    "status": "pending",
    "actionType": "execute_python_in_sandbox",
    "toolName": "execute_python_in_sandbox",
    "toolInputJson": { "code": "import pandas as pd\n..." },
    "summary": "Execute Python code in sandbox",
    "reasoning": "Code execution requires approval",
    "riskLevel": "medium",
    "requestedByAgent": "coding_agent",
    "expiresAt": "2026-04-20T11:00:00Z",
    "requestedAt": "2026-04-20T10:30:00Z",
    "resolvedAt": null,
    "resolvedBy": null,
    "feedback": null
  }
]
```

### `GET /approvals/:approvalId`

Get full approval details (including the code/action to review).

### `POST /approvals/:approvalId/resolve`

Approve or reject.

```json
// Request
{ "decision": "approved", "feedback": "Looks good" }
// or
{ "decision": "rejected", "feedback": "Do not run this code" }

// Response 200 — updated approval record
```

**Behavior:**
- `approved` → run resumes (status back to `queued`)
- `rejected` → run fails with `APPROVAL_REJECTED` error code
- Expired approvals (past `expiresAt`) are auto-expired every minute → run fails with `APPROVAL_EXPIRED`
- Cancelled runs auto-cancel their pending approvals

---

## Memory

### `GET /memory/threads/:threadId/summaries?limit=10`

Get conversation summaries for a thread (written by reflection runs).

```json
// Response 200
[
  {
    "id": "sum_123",
    "tenantId": "tenant_dev",
    "threadId": "thread_abc123",
    "runId": "run_reflection_456",
    "summary": "User asked about Tesla stock. Research found revenue growth of 12%...",
    "tokensEstimate": 150,
    "createdAt": "2026-04-20T10:01:00Z"
  }
]
```

### `GET /memory/long-term`

Get long-term memories for the current user.

```json
// Response 200
[
  {
    "id": "mem_456",
    "tenantId": "tenant_dev",
    "userId": "user_123",
    "kind": "preference",
    "title": "Output format",
    "content": "User prefers concise answers with tables",
    "metadata": {},
    "createdAt": "2026-04-19T15:00:00Z",
    "lastAccessedAt": "2026-04-20T10:00:00Z"
  }
]
```

### `DELETE /memory/long-term/:id`

Delete a long-term memory. Returns the deleted record or 404.

---

## Health & Metrics (No Auth Required)

### `GET /health`

```json
// Response 200
{ "status": "ok", "info": { "database": { "status": "up" } } }
```

### `GET /ready`

Same as health — use for readiness probes.

### `GET /metrics`

Prometheus-format metrics. Includes:
- `http_request_duration_seconds` — request latency
- `sse_active_connections` — open SSE connections
- `run_state_transitions_total` — state machine transitions

---

## Error Response Format

All errors follow this shape:

```json
{
  "statusCode": 400,
  "message": "Validation failed: message is required",
  "timestamp": "2026-04-20T10:00:00Z"
}
```

| Status | Meaning |
|---|---|
| 400 | Bad request / validation error |
| 401 | Authentication failed |
| 403 | Forbidden (wrong role or tenant) |
| 404 | Resource not found (or wrong tenant) |
| 429 | Rate limit (60 req/min) or quota exceeded |
| 500 | Internal server error (details redacted) |

---

## Rate Limits & Quotas

| Limit | Value | Response |
|---|---|---|
| API rate limit | 60 requests / minute | 429 |
| Credit cost per run | 10 base + tokens/1000 | 429 when exhausted |
| Concurrent runs | Per tenant (default 5) | 429 |

---

## CORS

Configured via `CORS_ORIGIN` env var (defaults to `http://localhost:3000`). Supports credentials.

---

## Typical UI Flow

```
1. Login
   → POST /auth/login → store accessToken + refreshToken

2. Load sidebar
   → GET /threads → render thread list

3. User creates or selects thread
   → POST /threads (new) or click existing
   → GET /threads/:threadId/messages (load chat history)

4. User sends message
   → POST /threads/:threadId/messages → get runId (202)

5. Connect to SSE immediately
   → GET /runs/:runId/stream
   - node.started → show "Researching..." / "Analyzing..."
   - node.completed → update progress
   - message.delta → append text to chat bubble
   - tool.started/finished → show tool activity indicator

6. Run completes
   - run.completed → render synthesis as assistant message
   - If artifact_uri present → show download button
   - run.failed → show error message
   - run.cancelled → show cancelled state

7. Download artifact (if available)
   → GET /runs/:runId/artifact → save file

8. Approval needed (if approval.requested event)
   → Show code review modal with toolInputJson + reasoning
   → User clicks Approve/Reject
   → POST /approvals/:approvalId/resolve
   → Agent resumes, more SSE events arrive

9. Rename thread
   → PATCH /threads/:threadId { "title": "..." }

10. Delete thread
    → DELETE /threads/:threadId (archives it, disappears from sidebar)

11. User sends follow-up
    → Repeat from step 4 (same threadId)

12. View memories
    → GET /memory/threads/:threadId/summaries
    → GET /memory/long-term
    → DELETE /memory/long-term/:id (to remove)
```

---

## SSE Client Example (JavaScript)

```javascript
async function streamRun(runId, token, onEvent) {
  const url = `http://localhost:5000/v1/agent-panel/runs/${runId}/stream`;
  const headers = {
    'Authorization': `Bearer ${token}`,
    'Accept': 'text/event-stream',
  };

  const response = await fetch(url, { headers });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();

    let eventType = '', data = '', id = '';
    for (const line of lines) {
      if (line.startsWith('event: ')) eventType = line.slice(7);
      else if (line.startsWith('id: ')) id = line.slice(4);
      else if (line.startsWith('data: ')) data = line.slice(6);
      else if (line === '' && eventType && data) {
        onEvent(eventType, JSON.parse(data), id);
        eventType = data = id = '';
      }
    }
  }
}

// Usage
streamRun('run_xyz', myToken, (event, data, id) => {
  switch (event) {
    case 'message.delta':
      appendToChat(data.delta);
      break;
    case 'node.started':
      showProgress(`${data.node} working...`);
      break;
    case 'run.completed':
      renderSynthesis(data.synthesis, data.sources);
      if (data.artifact_uri) showDownloadButton();
      break;
    case 'approval.requested':
      showApprovalDialog(data);
      break;
    case 'run.failed':
      showError(data.message);
      break;
  }
});
```

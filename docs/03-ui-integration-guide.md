# Node Control Plane — UI Integration Guide

## Base URL

```
http://localhost:5000/v1
```

All endpoints require the `v1/agent-panel` prefix.

---

## Authentication

Every request (except health/metrics) must include a JWT in the `Authorization` header:

```
Authorization: Bearer <access_token>
```

The JWT is RS256-signed and must contain these claims:

```json
{
  "sub": "user_123",
  "tenantId": "tenant_456",
  "roles": ["user"],
  "iat": 1744166400,
  "exp": 1744167300
}
```

- `sub` — User ID
- `tenantId` — Tenant/organization ID (used for data isolation)
- `roles` — Optional. Include `"admin"` for elevated operations.

**Token lifetime:** 15 minutes. Refresh before expiry.

**Error responses:**

| Status | Meaning |
| ------ | ------- |
| 401 | Missing, expired, or invalid token |
| 403 | Insufficient role for the operation |
| 429 | Rate limit exceeded (60 req/min) |

---

## Endpoints

### Create Thread

```
POST /v1/agent-panel/threads
```

**Request:**
```json
{
  "title": "My conversation"
}
```

`title` is optional.

**Response (201):**
```json
{
  "id": "thread_a1b2c3d4-...",
  "tenantId": "tenant_456",
  "userId": "user_123",
  "title": "My conversation",
  "status": "active",
  "createdAt": "2026-04-09T07:00:00.000Z",
  "updatedAt": "2026-04-09T07:00:00.000Z"
}
```

---

### Get Thread

```
GET /v1/agent-panel/threads/:threadId
```

**Response (200):** Same shape as create response.

**Errors:** 404 if thread not found or belongs to a different tenant.

---

### Send Message (Create Run)

This is the primary action — sends a user message and starts an agent run.

```
POST /v1/agent-panel/threads/:threadId/messages
```

**Request:**
```json
{
  "message": "Analyze this codebase",
  "agentProfile": "code-agent",
  "metadata": {
    "source": "web"
  }
}
```

| Field | Type | Required | Notes |
| ----- | ---- | -------- | ----- |
| `message` | string | Yes | Non-empty |
| `agentProfile` | string | Yes | `"code-agent"` or `"research-agent"` |
| `metadata` | object | No | Arbitrary key-value pairs |

**Response (202 Accepted):**
```json
{
  "runId": "run_e5f6g7h8-...",
  "threadId": "thread_a1b2c3d4-...",
  "status": "queued"
}
```

The run is queued, not completed. Use SSE streaming to receive real-time progress.

**Errors:**

| Status | Meaning |
| ------ | ------- |
| 400 | Validation error (missing message, invalid agentProfile) |
| 404 | Thread not found |
| 429 | Quota exceeded (credits, concurrent runs, or run limit) |

---

### Get Run

```
GET /v1/agent-panel/runs/:runId
```

**Response (200):**
```json
{
  "id": "run_e5f6g7h8-...",
  "threadId": "thread_a1b2c3d4-...",
  "tenantId": "tenant_456",
  "userId": "user_123",
  "status": "running",
  "agentProfile": "code-agent",
  "startedAt": "2026-04-09T07:00:01.000Z",
  "completedAt": null,
  "errorCode": null,
  "errorMessage": null,
  "createdAt": "2026-04-09T07:00:00.000Z",
  "updatedAt": "2026-04-09T07:00:01.000Z"
}
```

**Run statuses:**

| Status | Meaning |
| ------ | ------- |
| `queued` | Waiting for worker to pick up |
| `running` | Agent is executing |
| `waiting_approval` | Paused — needs human approval |
| `cancelling` | Cancel requested, waiting for worker to stop |
| `completed` | Finished successfully |
| `failed` | Finished with error |
| `cancelled` | Cancelled by user |

---

### Get Run Events (Historical)

```
GET /v1/agent-panel/runs/:runId/events?afterSequence=0
```

Returns persisted events for replay or debugging. Use `afterSequence` to paginate.

**Response (200):**
```json
[
  {
    "id": "evt_1",
    "runId": "run_e5f6g7h8-...",
    "threadId": "thread_a1b2c3d4-...",
    "eventType": "message.delta",
    "sequence": 1,
    "payload": { "role": "assistant", "delta": "Hello", "sequence": 1 },
    "createdAt": "2026-04-09T07:00:02.000Z"
  }
]
```

---

### Stream Run Events (SSE)

This is the primary real-time channel. Connect immediately after creating a run.

```
GET /v1/agent-panel/runs/:runId/stream
```

**Headers:**
```
Authorization: Bearer <token>
Accept: text/event-stream
```

**SSE event format:**

```
event: <eventType>
id: <sequence>
data: <json>
```

**Event types you'll receive:**

#### `run.started`
Agent has begun execution.
```
event: run.started
id: 1
data: {}
```

#### `message.delta`
Incremental text output. Append `delta` to build the full message.
```
event: message.delta
id: 12
data: {"role":"assistant","delta":"Here is my analysis","sequence":12}
```

#### `tool.started`
Agent is calling a tool.
```
event: tool.started
id: 13
data: {"toolName":"search_web","toolCallId":"tool_abc"}
```

Note: `args` are redacted for security.

#### `tool.finished`
Tool call completed.
```
event: tool.finished
id: 14
data: {"toolName":"search_web","toolCallId":"tool_abc","status":"success","durationMs":842}
```

#### `approval.required`
Agent needs human approval to proceed. Show a prompt to the user.
```
event: approval.required
id: 15
data: {"approvalId":"appr_xyz","actionType":"external_side_effect","summary":"Send data to external API","expiresAt":"2026-04-09T08:00:00Z"}
```

#### `run.completed`
Run finished successfully. Stream will close after this event.
```
event: run.completed
id: 50
data: {"status":"completed"}
```

#### `run.failed`
Run finished with an error. Stream will close.
```
event: run.failed
id: 50
data: {"status":"failed","errorCode":"TOOL_TIMEOUT","retryable":true,"message":"Search tool timed out"}
```

#### `run.cancelled`
Run was cancelled. Stream will close.
```
event: run.cancelled
id: 50
data: {"status":"cancelled"}
```

#### `shutdown`
Server is shutting down. Reconnect after a short delay.
```
event: shutdown
data: {"reason":"server_shutdown"}
```

#### Heartbeat
Sent every 15 seconds to keep the connection alive. Not a named event.
```
:heartbeat
```

**Reconnection:**

If the connection drops, reconnect with the `Last-Event-ID` header set to the last `id` you received. The server will replay missed events from the database, then switch to live streaming.

```
GET /v1/agent-panel/runs/:runId/stream
Last-Event-ID: 12
```

**Terminal runs:**

If you connect to a run that's already `completed`, `failed`, or `cancelled`, the server sends one final status event and closes the stream immediately.

---

### Cancel Run

```
POST /v1/agent-panel/runs/:runId/cancel
```

No request body needed.

**Response (200):**
```json
{
  "status": "cancelling"
}
```

Or if the run was still queued:
```json
{
  "status": "cancelled"
}
```

Cancellation is cooperative — the agent finishes its current step, then stops. The SSE stream will eventually receive a `run.cancelled` event.

If the run is already in a terminal state, the response returns the current status with no side effects.

---

### Resolve Approval

When the user sees an `approval.required` event, present the approval UI and submit their decision:

```
POST /v1/agent-panel/approvals/:approvalId/resolve
```

**Request:**
```json
{
  "decision": "approved",
  "resolutionPayload": {
    "override": false
  }
}
```

| Field | Type | Required | Notes |
| ----- | ---- | -------- | ----- |
| `decision` | string | Yes | `"approved"` or `"rejected"` |
| `resolutionPayload` | object | No | Optional overrides passed to the agent |

**Response (200):** The updated approval record.

After approval, the agent resumes automatically. You'll see new events on the SSE stream.

**Errors:** 400 if already resolved, 404 if not found or wrong tenant.

---

### Health Check

```
GET /v1/agent-panel/health
GET /v1/agent-panel/ready
```

No authentication required. Returns 200 if the service is healthy.

---

### Metrics

```
GET /v1/agent-panel/metrics
```

No authentication required. Returns Prometheus-format metrics.

---

## Typical UI Flow

```
1. User opens app
   → Authenticate, obtain JWT

2. User starts a conversation
   → POST /v1/agent-panel/threads  →  get threadId

3. User sends a message
   → POST /v1/agent-panel/threads/:threadId/messages  →  get runId (202)

4. Immediately connect to SSE
   → GET /v1/agent-panel/runs/:runId/stream

5. Render events as they arrive:
   - message.delta  →  append text to chat bubble
   - tool.started   →  show "Searching..." indicator
   - tool.finished  →  hide indicator, show result
   - approval.required  →  show approval dialog

6. If approval needed:
   → User clicks Approve/Reject
   → POST /v1/agent-panel/approvals/:approvalId/resolve
   → Agent resumes, more events arrive on SSE

7. Run completes:
   - run.completed  →  show final message, close stream
   - run.failed     →  show error, offer retry
   - run.cancelled  →  show cancelled state

8. User sends another message
   → Repeat from step 3 (same threadId)
```

---

## SSE Client Example (JavaScript)

```javascript
function streamRun(runId, token, onEvent) {
  const url = `http://localhost:5000/v1/agent-panel/runs/${runId}/stream`;
  const eventSource = new EventSource(url, {
    headers: { 'Authorization': `Bearer ${token}` }
  });

  // Note: native EventSource doesn't support custom headers.
  // Use a library like eventsource-parser or fetch-based SSE instead:

  async function connect(lastEventId) {
    const headers = {
      'Authorization': `Bearer ${token}`,
      'Accept': 'text/event-stream',
    };
    if (lastEventId) headers['Last-Event-ID'] = lastEventId;

    const response = await fetch(url, { headers });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let currentId = lastEventId;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); // keep incomplete line

      let eventType = '';
      let data = '';

      for (const line of lines) {
        if (line.startsWith('event: ')) {
          eventType = line.slice(7);
        } else if (line.startsWith('id: ')) {
          currentId = line.slice(4);
        } else if (line.startsWith('data: ')) {
          data = line.slice(6);
        } else if (line === '') {
          // End of event
          if (eventType && data) {
            onEvent(eventType, JSON.parse(data), currentId);
          }
          eventType = '';
          data = '';
        }
      }
    }

    // Stream ended — check if it was a server shutdown
    // If so, reconnect after delay
    return currentId;
  }

  return connect(null);
}

// Usage:
streamRun('run_abc', myToken, (event, data, id) => {
  switch (event) {
    case 'message.delta':
      appendToChat(data.delta);
      break;
    case 'tool.started':
      showToolIndicator(data.toolName);
      break;
    case 'tool.finished':
      hideToolIndicator(data.toolCallId);
      break;
    case 'approval.required':
      showApprovalDialog(data.approvalId, data.summary);
      break;
    case 'run.completed':
      markRunComplete();
      break;
    case 'run.failed':
      showError(data.message, data.retryable);
      break;
  }
});
```

---

## Error Response Format

All errors follow this shape:

```json
{
  "statusCode": 400,
  "message": "Validation failed: message is required",
  "timestamp": "2026-04-09T07:00:00.000Z"
}
```

| Status | Meaning |
| ------ | ------- |
| 400 | Bad request / validation error |
| 401 | Authentication failed |
| 403 | Forbidden (wrong role or tenant) |
| 404 | Resource not found (or wrong tenant) |
| 429 | Rate limit or quota exceeded |
| 500 | Internal server error (details redacted) |

---

## Rate Limits & Quotas

| Limit | Value | Response |
| ----- | ----- | -------- |
| API rate limit | 60 requests / minute | 429 |
| Credit cost per run | 10 base + tokens/1000 | 429 when exhausted |
| Concurrent runs | Per tenant (default 5) | 429 |
| Approvals | Per tenant (default 100/month) | 429 at 100% |

When approaching quota limits, plan to show warnings in the UI. The exact thresholds can be queried from the run creation response (429 body will include the reason).

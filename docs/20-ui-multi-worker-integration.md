# UI Integration Guide — Multi-Worker Support

**Date:** 2026-04-27
**Audience:** Frontend developers
**Prerequisite:** Existing UI integration with agent-panel API (doc 12)

---

## Overview

The platform has two agent workers. The UI switches between them by passing a different `agentProfile` in the message request. All other APIs (auth, threads, history, SSE, artifacts, approvals) are identical regardless of which worker processes the run.

| Worker | Profile values | Best for |
|---|---|---|
| agent-worker | `research-agent`, `code-agent` | Fixed workflows — research, financial analysis, code execution |
| agent-swarm | `swarm` | Complex, open-ended queries — multi-company comparisons, deep research with dynamic sub-agents |

---

## Sending a Message

```typescript
// The ONLY difference: agentProfile value
const response = await fetch(`/v1/agent-panel/threads/${threadId}/messages`, {
    method: 'POST',
    headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
    },
    body: JSON.stringify({
        message: userInput,
        agentProfile: selectedProfile,  // "research-agent" | "code-agent" | "swarm"
    }),
});

const { runId } = await response.json();
```

---

## UI Component: Agent Selector

```
┌──────────────────────────────────────────────────┐
│                                                  │
│  ┌──────────────┐                                │
│  │ Agent Mode ▼ │                                │
│  ├──────────────┤                                │
│  │ ○ Research    │  Fast, focused analysis        │
│  │ ○ Code       │  With code execution            │
│  │ ● Swarm      │  Deep multi-agent research      │
│  └──────────────┘                                │
│                                                  │
│  ┌──────────────────────────────────────┐  ┌──┐ │
│  │ Compare NVIDIA, AMD, and Intel...    │  │➤ │ │
│  └──────────────────────────────────────┘  └──┘ │
└──────────────────────────────────────────────────┘
```

Suggested profile-to-label mapping:

```typescript
const AGENT_PROFILES = [
    { value: 'research-agent', label: 'Research', description: 'Web search + financial data' },
    { value: 'code-agent', label: 'Code', description: 'With Python/JS code execution' },
    { value: 'swarm', label: 'Swarm', description: 'Multi-agent deep research' },
];
```

---

## SSE Stream — Event Types

Connect to SSE the same way regardless of worker:

```typescript
const eventSource = new EventSource(
    `/v1/agent-panel/runs/${runId}/stream`,
    { headers: { 'Authorization': `Bearer ${token}` } }
);
```

### Events from both workers (handle these)

| Event | Data | UI Action |
|---|---|---|
| `run.started` | `{}` | Show loading state |
| `node.started` | `{node: "supervisor"}` | Show "Planning..." |
| `node.completed` | `{node: "synthesis", resultLength: 5000}` | Update progress |
| `run.completed` | `{synthesis: "...", artifact_uri: "...", sources: [...]}` | Render response |
| `run.failed` | `{errorCode: "...", message: "..."}` | Show error |
| `run.cancelled` | `{}` | Show cancelled state |
| `approval.required` | `{approvalId, toolName, toolInput, summary}` | Show approval modal |

### Events only from agent-worker (optional)

| Event | Data | UI Action |
|---|---|---|
| `tool.started` | `{toolName: "duckduckgo_search", node: "research_agent"}` | Show "Searching..." |
| `tool.finished` | `{toolName: "duckduckgo_search", status: "success"}` | Update progress |

### Events only from agent-swarm (optional)

| Event | Data | UI Action |
|---|---|---|
| `planner.iteration` | `{iteration: 1, taskCount: 6, reasoning: "..."}` | Show "Planning: 6 tasks" |
| `sub_agent.spawned` | `{id: "sa_1", skill: "research", task: "Find NVIDIA..."}` | Add to progress list |
| `sub_agent.completed` | `{id: "sa_1", skill: "research", resultLength: 3500}` | Mark as done |
| `sub_agent.failed` | `{error: "..."}` | Mark as failed |
| `planner.evaluation` | `{pass: false, reason: "Need more data on Intel"}` | Show "Re-planning..." |

### Recommended SSE handler

```typescript
eventSource.onmessage = (event) => {
    const data = JSON.parse(event.data);
    const type = event.type || data.eventType;

    switch (type) {
        // === Universal (both workers) ===
        case 'run.started':
            setStatus('running');
            break;

        case 'run.completed':
            setStatus('completed');
            if (data.artifact_uri) {
                setArtifact({ uri: data.artifact_uri, runId });
            } else {
                setResponse(data.synthesis);
                setSources(data.sources || []);
            }
            eventSource.close();
            break;

        case 'run.failed':
            setStatus('failed');
            setError(data.message || data.errorCode);
            eventSource.close();
            break;

        case 'approval.required':
            setStatus('waiting_approval');
            setApproval({
                id: data.approvalId,
                toolName: data.toolName,
                toolInput: data.toolInput,
                summary: data.summary,
            });
            break;

        // === agent-worker progress ===
        case 'node.started':
            setProgress(`${nodeLabel(data.node)}...`);
            break;

        case 'tool.started':
            setProgress(`${data.node}: ${data.toolName}...`);
            break;

        // === agent-swarm progress ===
        case 'planner.iteration':
            setProgress(`Planning (iteration ${data.iteration}): ${data.taskCount} tasks`);
            break;

        case 'sub_agent.spawned':
            addSubAgent({ id: data.id, skill: data.skill, task: data.task, status: 'running' });
            break;

        case 'sub_agent.completed':
            updateSubAgent(data.id, 'completed');
            break;

        case 'sub_agent.failed':
            updateSubAgent(data.id, 'failed');
            break;

        case 'planner.evaluation':
            if (!data.pass) setProgress('Re-planning — need more data...');
            break;
    }
};

function nodeLabel(node: string): string {
    const labels: Record<string, string> = {
        compact: 'Preparing',
        supervisor: 'Planning',
        research_agent: 'Researching',
        financial_agent: 'Analyzing financials',
        coding_agent: 'Writing code',
        code_executor: 'Running code',
        browsing_agent: 'Browsing web',
        evaluator: 'Evaluating',
        synthesis_agent: 'Synthesizing',
        synthesis: 'Synthesizing',
        planner_loop: 'Planning',
        doc_agent: 'Generating document',
    };
    return labels[node] || node;
}
```

---

## Swarm Progress UI (optional enhancement)

For agent-swarm runs, show a live task list:

```
┌─────────────────────────────────────────────┐
│ 🔄 Planning iteration 1 (6 tasks)          │
│                                             │
│  ✅ research: NVIDIA AI strategy            │
│  ✅ research: AMD AI strategy               │
│  🔄 research: Intel AI strategy             │
│  ✅ financial: NVIDIA financials             │
│  ✅ financial: AMD financials                │
│  ✅ financial: Intel financials              │
│                                             │
│ 🔄 Evaluating results...                   │
└─────────────────────────────────────────────┘
```

State management:

```typescript
const [subAgents, setSubAgents] = useState<Map<string, SubAgentStatus>>(new Map());

function addSubAgent(agent: { id: string; skill: string; task: string }) {
    setSubAgents(prev => new Map(prev).set(agent.id, { ...agent, status: 'running' }));
}

function updateSubAgent(id: string, status: 'completed' | 'failed') {
    setSubAgents(prev => {
        const next = new Map(prev);
        const existing = next.get(id);
        if (existing) next.set(id, { ...existing, status });
        return next;
    });
}
```

---

## Artifact Download

Same for both workers:

```typescript
// When run.completed has artifact_uri:
if (artifact_uri) {
    // Show download button instead of text response
    const downloadUrl = `/v1/agent-panel/runs/${runId}/artifact`;

    return (
        <a href={downloadUrl} download
           headers={{ 'Authorization': `Bearer ${token}` }}>
            📄 Download Report
        </a>
    );
}
```

---

## Approval Flow

Same for both workers:

```typescript
// When approval.required event arrives:
function ApprovalModal({ approval, onResolve }) {
    return (
        <div>
            <h3>Approval Required</h3>
            <p>{approval.summary}</p>
            <pre>{JSON.stringify(approval.toolInput, null, 2)}</pre>
            <button onClick={() => onResolve('approved')}>Approve</button>
            <button onClick={() => onResolve('rejected')}>Reject</button>
        </div>
    );
}

async function resolveApproval(approvalId: string, decision: string, feedback?: string) {
    await fetch(`/v1/agent-panel/approvals/${approvalId}/resolve`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, feedback }),
    });
    // Reconnect SSE — run will resume
}
```

---

## Summary

| What UI does | How | Same for both workers? |
|---|---|---|
| Select agent | `agentProfile` in request body | N/A — this IS the switch |
| Send message | `POST /threads/:id/messages` | ✅ |
| Stream progress | `GET /runs/:id/stream` (SSE) | ✅ (extra events from swarm are optional) |
| Display response | Read `synthesis` from `run.completed` | ✅ |
| Download file | `GET /runs/:id/artifact` | ✅ |
| Show history | `GET /threads/:id/messages` | ✅ |
| Approve action | `POST /approvals/:id/resolve` | ✅ |
| Cancel run | `POST /runs/:id/cancel` | ✅ |

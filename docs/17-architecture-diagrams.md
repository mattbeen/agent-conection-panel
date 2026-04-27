# System Architecture

## Full System Overview

```mermaid
graph TB
    subgraph Clients
        SLACK[Slack]
        UI[Web UI]
    end

    subgraph "agent-panel (NestJS)"
        AP_AUTH[Auth Module<br/>JWT Login/Refresh]
        AP_SLACK[Slack Module<br/>Events, OAuth, Mapping]
        AP_THREADS[Threads Module<br/>CRUD, History]
        AP_RUNS[Runs Module<br/>Create, Cancel, Status]
        AP_STREAM[Stream Module<br/>SSE Real-time]
        AP_APPROVALS[Approvals Module<br/>Resolve, Expire]
        AP_MEMORY[Memory Module<br/>CRUD for LTM]
        AP_KAFKA_P[Kafka Producer]
        AP_KAFKA_C[Kafka Consumers<br/>Results, Events, Approvals]
        AP_HEALTH[Health + Metrics]
    end

    subgraph Kafka
        K_REQ[agent.run.requested]
        K_EVT[agent.run.events]
        K_RES[agent.run.results]
        K_APR[agent.run.approvals]
        K_DLQ[agent.deadletter]
    end

    subgraph "agent-worker (Python)"
        AW_CONSUMER[Kafka Consumer<br/>Bounded Concurrency]
        AW_HARNESS[Agent Harness<br/>Policy, Timeout, Cancel<br/>Tool Wrapping, Events]
        AW_GRAPH[LangGraph StateGraph]
        AW_REFLECT[Reflection Handler]
        AW_MEMORY[Memory Service<br/>Retrieve Summaries + LTM]
        AW_PERIODIC[Periodic Tasks<br/>Dedupe Cleanup]
    end

    subgraph Infrastructure
        PG[(PostgreSQL 16<br/>Runs, Events, Checkpoints<br/>Approvals, Memory)]
        MINIO[(MinIO / S3<br/>PDF, DOCX, XLSX)]
        LLM[LM Studio / OpenAI<br/>LLM Endpoint]
        DOCKER[Docker<br/>Code + Browser Sandboxes]
    end

    SLACK -->|Events API| AP_SLACK
    UI -->|REST + SSE| AP_AUTH
    UI --> AP_THREADS
    UI --> AP_RUNS
    UI --> AP_STREAM
    UI --> AP_APPROVALS
    UI --> AP_MEMORY

    AP_SLACK --> AP_RUNS
    AP_RUNS --> AP_KAFKA_P
    AP_KAFKA_P -->|publish| K_REQ
    AP_KAFKA_C -->|consume| K_EVT
    AP_KAFKA_C -->|consume| K_RES
    AP_KAFKA_C -->|consume| K_APR

    AP_RUNS -->|spawn reflection| AP_KAFKA_P
    AP_APPROVALS -->|resolve| AP_KAFKA_P
    AP_KAFKA_P -->|approval.resolved| K_APR

    K_RES -->|run.completed| AP_KAFKA_C
    AP_KAFKA_C -->|Slack reply| AP_SLACK
    AP_SLACK -->|text + file| SLACK

    K_REQ -->|consume| AW_CONSUMER
    AW_CONSUMER --> AW_HARNESS
    AW_HARNESS -->|task run| AW_GRAPH
    AW_HARNESS -->|reflection run| AW_REFLECT
    AW_HARNESS -->|retrieve| AW_MEMORY

    AW_GRAPH --> LLM
    AW_GRAPH --> DOCKER
    AW_REFLECT --> LLM

    AW_HARNESS -->|events| K_EVT
    AW_HARNESS -->|results| K_RES
    AW_HARNESS -->|approval.requested| K_APR
    AW_HARNESS -->|dead letter| K_DLQ

    K_APR -->|approval.resolved| AW_CONSUMER

    AP_RUNS --> PG
    AP_THREADS --> PG
    AP_APPROVALS --> PG
    AP_MEMORY --> PG
    AW_HARNESS --> PG
    AW_MEMORY --> PG
    AW_REFLECT --> PG
    AW_GRAPH -->|checkpoints| PG
    AW_GRAPH -->|artifacts| MINIO
```

## Agent Worker — LangGraph Flow

```mermaid
graph TD
    START((START)) --> compact

    compact[compact<br/><i>Summarize if >50 msgs</i>]
    compact --> supervisor

    supervisor[supervisor<br/><i>Plan + Route + Date Tool</i><br/><i>Reads: memory, eval feedback</i>]

    supervisor -->|"Send(agents)"| RA
    supervisor -->|"Send(agents)"| FA
    supervisor -->|"Send(agents)"| CA
    supervisor -->|"Send(agents)"| BA
    supervisor -->|"agents=[]"| synthesis

    RA[research_agent<br/><i>DuckDuckGo, Serper</i>]
    FA[financial_agent<br/><i>Stock Price, Financials,<br/>Key Statistics</i>]
    CA[coding_agent<br/><i>Generate Python/JS code</i>]
    BA[browsing_agent<br/><i>Playwright script → sandbox</i>]
    CE[code_executor<br/><i>Docker sandbox<br/>HITL approval gate</i>]

    CA --> CE

    RA --> evaluator
    FA --> evaluator
    CE --> evaluator
    BA --> evaluator

    evaluator[evaluator<br/><i>PASS → synthesis<br/>FAIL → supervisor (max 2)</i>]

    evaluator -->|PASS or retry≥2| synthesis
    evaluator -->|FAIL & retry<2| supervisor

    synthesis[synthesis_agent<br/><i>Combine all results + memory<br/>Skip LLM if format-only</i>]

    synthesis -->|"output_format != markdown"| doc_agent
    synthesis -->|"output_format == markdown"| END_NODE

    doc_agent[doc_agent<br/><i>Direct tool call<br/>PDF / DOCX / XLSX / CSV<br/>Upload to MinIO</i>]

    doc_agent --> END_NODE((END))

    style supervisor fill:#4a9eff,color:#fff
    style evaluator fill:#ff9f43,color:#fff
    style synthesis fill:#2ed573,color:#fff
    style doc_agent fill:#a55eea,color:#fff
    style CE fill:#ff6b6b,color:#fff
```

## Agent Harness — Cross-Cutting Concerns

```mermaid
graph LR
    subgraph "AgentHarness.run()"
        direction TB
        CLAIM[1. Claim Run<br/><i>Atomic DB update</i>]
        POLICY[2. Load Policy<br/><i>Timeout, tool config</i>]
        WORKSPACE[3. Provision Workspace<br/><i>WorkspaceManager</i>]
        MEMORY[4. Retrieve Memory<br/><i>Summaries + LTM</i>]
        TOOLS[5. Prepare Tools<br/><i>wrap_tool: timeout,<br/>retry, metrics, approval</i>]
        BUILD[6. Build Graph<br/><i>Inject tools + emit</i>]
        EXEC[7. Execute<br/><i>asyncio.timeout<br/>Cancel check per step</i>]
        TERMINAL[8. Terminal State<br/><i>complete / fail / cancel</i>]
        CLEANUP[9. Cleanup<br/><i>Flush events, evict cache,<br/>metrics, flush traces</i>]

        CLAIM --> POLICY --> WORKSPACE --> MEMORY --> TOOLS --> BUILD --> EXEC --> TERMINAL --> CLEANUP
    end

    subgraph "Catches"
        TIMEOUT[TimeoutError<br/><i>MAX_DURATION_EXCEEDED</i>]
        APPROVAL[ApprovalRequired<br/><i>Park run, emit to Kafka</i>]
        ERROR[Exception<br/><i>fail_run, re-raise</i>]
    end

    EXEC -.-> TIMEOUT
    EXEC -.-> APPROVAL
    EXEC -.-> ERROR
```

## Kafka Topic Flow

```mermaid
sequenceDiagram
    participant UI as Web UI / Slack
    participant Panel as agent-panel
    participant Kafka
    participant Worker as agent-worker
    participant MinIO

    UI->>Panel: POST /threads/:id/messages
    Panel->>Panel: Create run (DB)
    Panel->>Kafka: run.requested

    Kafka->>Worker: run.requested
    Worker->>Worker: Claim → Execute Graph

    loop Per graph node
        Worker->>Kafka: node.started / tool.started / tool.finished / node.completed
        Kafka->>Panel: Progress events
        Panel->>UI: SSE stream
    end

    alt Approval Required
        Worker->>Kafka: approval.requested
        Kafka->>Panel: Show to reviewer
        Panel->>UI: Approval prompt
        UI->>Panel: POST /approvals/:id/resolve
        Panel->>Kafka: approval.resolved
        Kafka->>Worker: Resume run
    end

    alt Document Generated
        Worker->>MinIO: Upload PDF/DOCX/XLSX
        Worker->>Kafka: run.completed (with artifact_uri)
        Kafka->>Panel: Deliver result
        Panel->>MinIO: Download artifact
        Panel->>UI: File attachment
    else Text Only
        Worker->>Kafka: run.completed (synthesis)
        Kafka->>Panel: Deliver result
        Panel->>UI: Text response
    end

    Note over Panel,Worker: After task run completes
    Panel->>Panel: Spawn reflection run
    Panel->>Kafka: run.requested (kind=reflection)
    Kafka->>Worker: Execute reflection
    Worker->>Worker: Summarize → Write to memory tables
    Worker->>Kafka: run.completed (reflection)
```

## Data Model

```mermaid
erDiagram
    threads ||--o{ runs : "has many"
    runs ||--o{ run_events : "has many"
    runs ||--o{ approvals : "has many"
    threads ||--o{ thread_summaries : "has many"

    threads {
        text id PK
        text tenant_id
        text user_id
        text title
        text status
        text slack_team_id
        text slack_channel_id
        text slack_thread_ts
    }

    runs {
        text id PK
        text thread_id FK
        text tenant_id
        text user_id
        text status
        text kind
        text parent_run_id
        text agent_profile
        text message
        text workspace_id
        text source
        text error_code
    }

    run_events {
        text id PK
        text run_id FK
        text event_type
        bigint sequence
        jsonb payload
    }

    approvals {
        text id PK
        text run_id FK
        text tenant_id
        text thread_id
        text status
        text action_type
        text tool_name
        jsonb tool_input_json
        text feedback
        timestamptz expires_at
    }

    thread_summaries {
        text id PK
        text tenant_id
        text thread_id FK
        text run_id FK
        text summary
    }

    long_term_memories {
        text id PK
        text tenant_id
        text user_id
        text kind
        text title
        text content
        jsonb metadata
    }

    artifacts {
        text id PK
        text run_id FK
        text thread_id FK
        text kind
        text storage_uri
    }
```

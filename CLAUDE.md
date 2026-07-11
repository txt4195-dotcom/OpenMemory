# CLAUDE.md

## OpenMemory Service

Hosted service:

- Railway project: `openmemory`
- Railway service: `openmemory-api`
- Public URL: `https://openmemory-api-production-44d8.up.railway.app`
- MCP endpoint: `https://openmemory-api-production-44d8.up.railway.app/mcp`
- Health check: `GET /health`

Storage:

- Current production mode is SQLite on Railway volume.
- Volume mount: `/data`
- Database path: `/data/openmemory.sqlite`
- This is sufficient for lightweight Codex/ReasoningBank memory use. Move to Postgres + pgvector only when memory volume, concurrency, or query latency demands it.

Secrets:

- Do not commit API keys.
- Railway source of truth: `OM_API_KEY` on service `openmemory-api`.
- Local MCP clients should store the same value in their own secret/env store.

Memory policy:

- Do not store raw conversations as long-term memory.
- Store distilled durable context with tags such as `conversation-distilled`.
- Store judged task-outcome memories separately with tags such as `reasoning`, `reasoningbank`, `task-outcome`, and `success` or `failure`.
- For project-specific memories, set `project_id`.

## Claude Connection

Use the MCP URL above with Bearer auth when the client supports HTTP MCP auth:

```text
Authorization: Bearer <OM_API_KEY>
```

If the client cannot send Bearer auth for HTTP MCP, use the HTTP API directly with:

```text
x-api-key: <OM_API_KEY>
```


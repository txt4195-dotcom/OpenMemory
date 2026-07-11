# codex.md

## OpenMemory MCP

Codex is configured to use the Railway-hosted OpenMemory MCP server:

```toml
[mcp_servers.openmemory]
url = "https://openmemory-api-production-44d8.up.railway.app/mcp"
bearer_token_env_var = "OPENMEMORY_API_KEY"
```

Current registration can be checked with:

```powershell
codex.cmd mcp get openmemory
codex.cmd mcp list
```

The MCP server exposes:

- `openmemory_query`
- `openmemory_store_project`
- `openmemory_store`
- `openmemory_list`
- `openmemory_get`
- `openmemory_reinforce`
- `openmemory_delete`

## Secrets

Do not write API keys into this repo.

- Railway source of truth: `OM_API_KEY` on service `openmemory-api`.
- Local Codex environment variable: `OPENMEMORY_API_KEY`.
- `OPENMEMORY_API_KEY` must match Railway `OM_API_KEY`.

To rotate the key:

1. Generate a new strong value.
2. Set Railway `OM_API_KEY` on `openmemory-api`.
3. Set local user env `OPENMEMORY_API_KEY` to the same value.
4. Restart Codex so the MCP client sees the new env value.
5. Verify with `codex.cmd mcp get openmemory` and an MCP `tools/list` or memory query.

## Memory Policy

Do not store raw conversation dumps.

Use these categories:

- `conversation_distilled`: durable preferences, project decisions, architecture rules, and operational constraints extracted from discussion.
- `task_reasoning`: ReasoningBank-style memory induced from a judged task outcome.

For task reasoning, require an explicit success/failure signal. Tag with:

```text
reasoning, reasoningbank, task-outcome, success|failure
```

Use metadata:

```json
{
  "source": "reasoningbank",
  "memory_kind": "task_reasoning",
  "outcome": "success-or-failure",
  "sector": "procedural-or-reflective",
  "generated_from": "public_trace"
}
```

For normal distilled conversation memory, use:

```json
{
  "source": "conversation",
  "memory_kind": "conversation_distilled",
  "sector": "semantic",
  "generated_from": "user_discussion"
}
```

## Railway Runtime

Current deployment:

- Project: `openmemory`
- Service: `openmemory-api`
- URL: `https://openmemory-api-production-44d8.up.railway.app`
- Volume: `/data`
- DB path: `/data/openmemory.sqlite`
- Embeddings: `synthetic`
- Health: `GET /health`

The package must be deployed from `packages/openmemory-js` as archive root:

```powershell
railway.cmd up packages/openmemory-js --path-as-root --service openmemory-api --ci
```


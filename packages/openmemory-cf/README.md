# openmemory-cf

Cloudflare-native OpenMemory runtime.

This package ports the memory path to:

- Durable Object SQLite for memory rows, waypoints, user summaries, temporal facts, and maintenance logs
- Vectorize for sector-specific embedding search, with separate hot/warm/cold indexes by dimension
- Workers AI for embeddings, with synthetic embeddings as a fallback
- Durable Object alarms for decay, reflection, and user summary maintenance

It intentionally does not bundle the Node server, `sqlite3`, `pg`, Redis, `ffmpeg`, or file-system ingestion paths from `openmemory-js`.

## Setup

Create the Vectorize indexes. The hot index must match `OM_VEC_DIM`; warm/cold indexes are used for decay-time dimension compression:

```bash
npx wrangler vectorize create openmemory-cf-768 --dimensions=768 --metric=cosine
npx wrangler vectorize create openmemory-cf-128 --dimensions=128 --metric=cosine
npx wrangler vectorize create openmemory-cf-32 --dimensions=32 --metric=cosine
```

Optional metadata indexes:

```bash
npx wrangler vectorize create-metadata-index openmemory-cf-768 --property-name=project_id --type=string
npx wrangler vectorize create-metadata-index openmemory-cf-128 --property-name=project_id --type=string
npx wrangler vectorize create-metadata-index openmemory-cf-32 --property-name=project_id --type=string
npx wrangler vectorize create-metadata-index openmemory-cf-768 --property-name=primary_sector --type=string
npx wrangler vectorize create-metadata-index openmemory-cf-128 --property-name=primary_sector --type=string
npx wrangler vectorize create-metadata-index openmemory-cf-32 --property-name=primary_sector --type=string
```

`OM_VECTOR_DIMENSION_COMPRESSION=true` moves stale low-salience vectors from the hot index to `OM_WARM_VEC_DIM` or `OM_COLD_VEC_DIM`. Queries fan out across all configured dimensions and merge the best hits, while Durable Object SQLite keeps the authoritative memory rows, summaries, waypoint graph, and vector cache.

Deploy:

```bash
npm install
npm run deploy
```

## API

- `POST /memory/add`
- `POST /memory/query`
- `GET /memory/:id?user_id=...`
- `PATCH /memory/:id`
- `DELETE /memory/:id?user_id=...`
- `POST /memory/reinforce`
- `POST /maintenance/decay`
- `POST /maintenance/reflect`
- `POST /maintenance/summarize`
- `POST /maintenance/run`

Every request is routed to a Durable Object by `user_id` from the body or query string, defaulting to `anonymous`.

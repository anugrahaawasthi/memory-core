# memory-core

Shared memory as an MCP server. One memory source, every AI platform.

## Design

Two layers, one interface:

1. **Observations** — namespaced, content-addressable key/value records
   (facts, preferences, decisions, project notes). This is the
   cross-platform shared memory: any MCP client (Hermes, Claude, …) reads
   and writes the same store.
2. **Knowledge search** — hybrid (BM25 + vectors) over indexed collections:
   Obsidian vault notes, exported conversation history (Hermes + Claude),
   imported memory observations.

The engine is [qmd](https://github.com/ai-workspace-lab/qmd) (our fork) —
collections, hybrid query, embedding. memory-core is the thin, qmd-agnostic
MCP surface; the engine stays swappable.

## Backends

| `MEMORY_BACKEND` | Store | Scope |
|---|---|---|
| `qmd-local` (default) | filesystem markdown + qmd local index | one host |
| `qmd-pg` | qmd's PostgreSQL bridge (`QMD_BACKEND=pg QMD_PG_URL=…`) | shared, multi-host |

`qmd-local` observations live in `~/.memory/observations/<namespace>/` as
frontmatter-markdown with content-hash filenames → idempotent writes, and
the directory is a qmd collection, so observations are searchable alongside
the vault.

## Run

```bash
npm install && npm run build

# stdio (Claude Code, Hermes CLI):
node dist/main.js

# HTTP (networked platforms):
MEMORY_HTTP_PORT=8636 MEMORY_HTTP_TOKEN=<secret> node dist/main.js
```

## Hermes registration

```bash
hermes mcp add memory --command node --args /path/to/memory-core/dist/main.js
# or, for HTTP:
hermes mcp add memory --url http://127.0.0.1:8636/mcp
```

## Claude registration (Claude Code)

```json
{ "mcpServers": { "memory": { "command": "node", "args": ["/path/to/memory-core/dist/main.js"] } } }
```

## Tools

| Tool | Purpose |
|---|---|
| `memory_search` | hybrid search over observations + all collections |
| `memory_put` | store/replace an observation (declarative facts) |
| `memory_get` | fetch one observation by key |
| `memory_list` | list stored observations |
| `memory_forget` | delete an observation (user-initiated only) |
| `memory_status` | backend health |

## Env

| Var | Default | Meaning |
|---|---|---|
| `MEMORY_BACKEND` | `qmd-local` | `qmd-local` or `qmd-pg` |
| `QMD_BIN` | `~/.local/bin/qmd` | qmd binary |
| `QMD_MEMORY_NS` | `shared` | namespace for observations |
| `MEMORY_DIR` | `~/.memory/observations` | observation store root |
| `MEMORY_HTTP_PORT` | stdio mode | set to serve HTTP instead |
| `MEMORY_HTTP_TOKEN` | none | required bearer token for HTTP |
| `OBSIDIAN_VAULT_PATH` | — | vault root (qmd collection) |

## Roadmap

- [ ] namespace-per-platform with read/write ACLs
- [ ] observation dedup/conflict surfacing (same key, different body)
- [ ] retrieval hooks (auto-inject top-k into prompts, opt-in per client)
- [ ] deployment recipe (LXC community script, Cloudflare tunnel / VPS)

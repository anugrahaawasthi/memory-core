/**
 * memory-core — shared memory MCP server.
 *
 * One memory source, every AI platform. Exposes two layers over MCP:
 *
 *   1. Observations (cross-platform shared memory) — namespaced key/value
 *      records with content-addressable storage, FTS + vector retrieval.
 *      This is what Claude, Hermes, and any MCP client read AND write.
 *   2. Knowledge search — hybrid (BM25 + vector) search over indexed
 *      collections: vault notes, conversation exports, anything on disk.
 *
 * Backends are pluggable via MEMORY_BACKEND:
 *   "qmd-pg"    — qmd's PostgreSQL bridge (shared, multi-host)
 *   "qmd-local" — qmd CLI against a local index (single-host, zero deps)
 *
 * Env:
 *   MEMORY_BACKEND       qmd-pg | qmd-local      (default: qmd-local)
 *   QMD_BACKEND=pg       (required by qmd when using qmd-pg)
 *   QMD_PG_URL           postgres DSN for qmd-pg
 *   QMD_MEMORY_NS        namespace for observations (default "shared")
 *   OBSIDIAN_VAULT_PATH  vault root, for qmd-local collection resolution
 *   MEMORY_HTTP_PORT     if set, serve streamable HTTP on this port;
 *                        otherwise stdio (for local MCP clients)
 *   MEMORY_HTTP_TOKEN    bearer token required on HTTP when set
 */

export { createServer, serveStdio, serveHttp } from "./server.js";
export { QmdLocalBackend } from "./backend-qmd-local.js";
export { QmdPgBackend } from "./backend-qmd-pg.js";
export type { MemoryBackend, ObservationRecord, SearchHit } from "./types.js";

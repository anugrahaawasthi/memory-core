/**
 * MCP server factory. Tool surface:
 *
 *   memory_search   — hybrid search over observations + all indexed collections
 *   memory_put      — store/replace an observation (idempotent, content-hashed)
 *   memory_get      — fetch one observation by key
 *   memory_list     — list observation keys
 *   memory_forget   — delete an observation
 *   memory_status   — backend health
 *
 * Transports: stdio (default, for local clients like Claude Code / Hermes)
 * or streamable HTTP (MEMORY_HTTP_PORT, for networked platforms; optional
 * bearer auth via MEMORY_HTTP_TOKEN).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { createServer as httpCreate } from "node:http";
import type { MemoryBackend } from "./types.js";
import { QmdLocalBackend } from "./backend-qmd-local.js";
import { QmdPgBackend } from "./backend-qmd-pg.js";

export function pickBackend(): MemoryBackend {
  const backend = process.env.MEMORY_BACKEND || "qmd-local";
  if (backend === "qmd-pg") return new QmdPgBackend();
  return new QmdLocalBackend();
}

export function createServer(backend: MemoryBackend = pickBackend()) {
  const mcp = new McpServer(
    { name: "memory-core", version: "0.1.0" },
    { instructions: "Shared memory: store and retrieve observations, and search the user's indexed knowledge (notes, conversation history, imported memory). Prefer memory_search over guessing from context; store durable facts with memory_put." },
  );

  mcp.tool(
    "memory_search",
    "Hybrid search (keywords + semantic) over the user's shared memory: observations, notes, conversation history, imported knowledge. Use before answering questions about the user's past, projects, or preferences.",
    {
      query: z.string().min(1).describe("Natural-language or keyword query"),
      scope: z.string().optional().describe("Restrict to a collection (e.g. 'observations', 'Obsidian Vault', 'hermes-sessions')"),
      mode: z.enum(["hybrid", "lex", "vec"]).optional().describe("hybrid (default) = BM25 + vectors; lex = keywords; vec = semantic"),
      limit: z.number().int().min(1).max(50).optional().describe("Max results (default 10)"),
    },
    async ({ query, scope, mode, limit }) => {
      const hits = await backend.search(query, { scope, mode, limit });
      if (hits.length === 0) {
        return { content: [{ type: "text" as const, text: `No results for: ${query}` }] };
      }
      const body = hits
        .map((h, i) => {
          const where = h.path ? `${h.source ? h.source + "/" : ""}${h.path}${h.line ? `:${h.line}` : ""}` : h.title;
          return `${i + 1}. ${where} (${Math.round(h.score * 100)}%)\n   ${h.snippet.replace(/\n/g, " ").slice(0, 300)}`;
        })
        .join("\n");
      return { content: [{ type: "text" as const, text: `Found ${hits.length} results for "${query}":\n\n${body}` }] };
    },
  );

  mcp.tool(
    "memory_put",
    "Store a durable observation (fact, preference, decision, project note) in shared memory. Same content = same record (idempotent). Namespaced so multiple platforms share one store without clobbering each other.",
    {
      key: z.string().min(1).max(120).describe("Stable short key, e.g. 'prefers-rsync-over-scp' or 'project-architecture'"),
      body: z.string().min(1).describe("The observation text. Write declarative facts, not instructions."),
      title: z.string().optional().describe("Human-readable title (defaults to key)"),
    },
    async ({ key, body, title }) => {
      const r = await backend.putObservation(key, body, { title });
      return { content: [{ type: "text" as const, text: `Stored '${key}' (hash ${r.hash}, ${r.created ? "new" : "unchanged"}).` }] };
    },
  );

  mcp.tool(
    "memory_get",
    "Fetch one observation by key.",
    { key: z.string().min(1) },
    async ({ key }) => {
      const rec = await backend.getObservation(key);
      if (!rec) return { content: [{ type: "text" as const, text: `No observation '${key}'.` }] };
      return { content: [{ type: "text" as const, text: `# ${rec.title}\n\n${rec.body}` }] };
    },
  );

  mcp.tool(
    "memory_list",
    "List all stored observations (keys + titles).",
    {},
    async () => {
      const all = await backend.listObservations();
      if (all.length === 0) return { content: [{ type: "text" as const, text: "No observations stored." }] };
      const body = all.map((o) => `- ${o.key}: ${o.title} (${o.updated_at.slice(0, 10)})`).join("\n");
      return { content: [{ type: "text" as const, text: `${all.length} observations:\n${body}` }] };
    },
  );

  mcp.tool(
    "memory_forget",
    "Delete an observation by key. Use only when the user explicitly asks to forget something.",
    { key: z.string().min(1) },
    async ({ key }) => {
      const ok = await backend.deleteObservation(key);
      return { content: [{ type: "text" as const, text: ok ? `Deleted '${key}'.` : `'${key}' not found.` }] };
    },
  );

  mcp.tool(
    "memory_status",
    "Check memory backend health and configuration.",
    {},
    async () => {
      const h = await backend.health();
      return {
        content: [{
          type: "text" as const,
          text: `backend=${backend.name} ok=${h.ok}\n${h.detail}`,
        }],
      };
    },
  );

  return mcp;
}

/** stdio entry (for local MCP clients: Hermes CLI, Claude Code, etc.) */
export async function serveStdio(backend?: MemoryBackend): Promise<void> {
  const mcp = createServer(backend);
  await mcp.connect(new StdioServerTransport());
  // keep the process alive; transport handles I/O
}

/** streamable-HTTP entry (for networked platforms). Returns the http server. */
export function serveHttp(backend?: MemoryBackend) {
  const mcp = createServer(backend);
  const token = process.env.MEMORY_HTTP_TOKEN;
  const httpServer = httpCreate(async (req, res) => {
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end("unauthorized");
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void transport.close());
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  const port = Number(process.env.MEMORY_HTTP_PORT || 8636);
  httpServer.listen(port, "127.0.0.1", () => {
    console.log(`[memory-core] http listening on 127.0.0.1:${port}`);
  });
  return httpServer;
}

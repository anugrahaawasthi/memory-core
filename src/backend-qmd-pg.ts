/**
 * qmd-pg backend — wraps qmd's PostgreSQL memory bridge (QMD_BACKEND=pg).
 *
 * This is the shared, multi-host, cross-platform backend: observations live in
 * Postgres (namespaced, content-addressable, FTS + pgvector), so any AI
 * platform on the network — Hermes, Claude, whatever comes next — reads and
 * writes the same store through this MCP server.
 *
 * Delegates to the qmd CLI (`qmd memory add/search/get/rm`, `qmd query`),
 * which owns the schema (qmd_memory*, qmd_ctx_*).
 */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import type { MemoryBackend, ObservationRecord, SearchHit, SearchOptions } from "./types.js";

const NAMESPACE = process.env.QMD_MEMORY_NS || "shared";

export class QmdPgBackend implements MemoryBackend {
  readonly name = "qmd-pg";
  private qmdPath: string;

  constructor(qmdPath = process.env.QMD_BIN || join(homedir(), ".local", "bin", "qmd")) {
    this.qmdPath = qmdPath;
  }

  /** Run qmd with optional stdin payload (execFile has no input option). */
  private qmd(args: string[], input?: string, timeoutMs = 60_000): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(this.qmdPath, args, { timeout: timeoutMs, encoding: "utf8" }, (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout as string);
      });
      child.stdin?.end(input ?? "");
    });
  }

  async putObservation(key: string, body: string, opts?: { title?: string }): Promise<{ hash: string; created: boolean }> {
    const args = ["memory", "add", key, "--namespace", NAMESPACE];
    if (opts?.title) args.push("--title", opts.title);
    await this.qmd(args, body); // body via stdin (handles newlines/quotes)
    return { hash: "", created: true }; // qmd prints the hash on stdout; parse when needed
  }

  async getObservation(key: string): Promise<ObservationRecord | null> {
    try {
      const out = await this.qmd(["memory", "get", key, "--namespace", NAMESPACE, "--json"]);
      const d = JSON.parse(out);
      return {
        key: d.key ?? key,
        title: d.title ?? key,
        body: d.body ?? d.text ?? "",
        namespace: d.namespace ?? NAMESPACE,
        created_at: d.created_at ?? "",
        updated_at: d.updated_at ?? "",
      };
    } catch {
      return null;
    }
  }

  async deleteObservation(key: string): Promise<boolean> {
    try {
      await this.qmd(["memory", "rm", key, "--namespace", NAMESPACE]);
      return true;
    } catch {
      return false;
    }
  }

  async listObservations(): Promise<{ key: string; title: string; updated_at: string }[]> {
    try {
      const out = await this.qmd(["memory", "ls", "--namespace", NAMESPACE, "--json"]);
      const arr = JSON.parse(out);
      return (Array.isArray(arr) ? arr : []).map((d: Record<string, unknown>) => ({
        key: String(d.key ?? ""),
        title: String(d.title ?? d.key ?? ""),
        updated_at: String(d.updated_at ?? ""),
      }));
    } catch {
      return [];
    }
  }

  async search(query: string, opts?: SearchOptions): Promise<SearchHit[]> {
    const limit = String(opts?.limit ?? 10);
    const searches = opts?.mode === "lex"
      ? [{ type: "lex", query }]
      : opts?.mode === "vec"
        ? [{ type: "vec", query }]
        : [{ type: "lex", query }, { type: "vec", query }];
    try {
      const out = await this.qmd(["query", JSON.stringify({ searches }), "--json", "--limit", limit], undefined, 120_000);
      const data = JSON.parse(out);
      const results = Array.isArray(data) ? data : data.results || [];
      return results.map((r: Record<string, unknown>) => ({
        source: String(r.collection || r.namespace || ""),
        path: String(r.path || r.key || ""),
        title: String(r.title || r.key || r.path || ""),
        score: Number(r.score ?? 0),
        snippet: String(r.snippet || r.text || "").slice(0, 500),
      }));
    } catch {
      return [];
    }
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      const out = await this.qmd(["pg", "status"], undefined, 30_000);
      return { ok: /✓|ok|healthy/i.test(out), detail: out.trim().slice(0, 200) };
    } catch (e) {
      return { ok: false, detail: String(e).slice(0, 200) };
    }
  }
}

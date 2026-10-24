/**
 * qmd-local backend — wraps the qmd CLI (no PostgreSQL required).
 *
 * Observations are stored as markdown files under MEMORY_DIR (default
 * ~/.memory/observations/), in a dedicated qmd collection. Content-addressable
 * naming (key-hash) gives idempotent writes; qmd update+embed keeps the index
 * fresh. Search goes through `qmd query` (hybrid) across all included
 * collections — vault, sessions, and observations together.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import type { MemoryBackend, ObservationRecord, SearchHit, SearchOptions } from "./types.js";

const exec = promisify(execFile);

const OBS_DIR = process.env.MEMORY_DIR || join(homedir(), ".memory", "observations");
const NAMESPACE = process.env.QMD_MEMORY_NS || "shared";
const COLLECTION = "observations";

function contentHash(body: string): string {
  return createHash("sha256").update(body).digest("hex").slice(0, 16);
}

/** Safe filename from a memory key: slug + content hash. */
function fileName(key: string, body: string): string {
  const slug = key.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "mem";
  return `${slug}-${contentHash(body)}.md`;
}

export class QmdLocalBackend implements MemoryBackend {
  readonly name = "qmd-local";
  private qmdPath: string;
  private ensured = false;

  constructor(qmdPath = process.env.QMD_BIN || join(homedir(), ".local", "bin", "qmd")) {
    this.qmdPath = qmdPath;
  }

  /** Register the observations directory as a qmd collection (once). */
  private async ensureCollection(): Promise<void> {
    if (this.ensured) return;
    this.ensured = true;
    try {
      await mkdir(join(OBS_DIR, NAMESPACE), { recursive: true });
      const out = await this.qmd(["collection", "list", "--json"], 30_000).catch(() => "");
      let names: string[] = [];
      try {
        const arr = JSON.parse(out);
        names = (Array.isArray(arr) ? arr : []).map((c: Record<string, unknown>) => String(c.name ?? ""));
      } catch {
        names = (out.match(/^[A-Za-z][\w -]*$/gm) || []).map(s => s.trim());
      }
      if (!names.includes(COLLECTION)) {
        await this.qmd(["collection", "add", OBS_DIR, "--name", COLLECTION], 60_000);
      }
    } catch {
      // non-fatal: search still works over other collections
    }
  }

  private async qmd(args: string[], timeoutMs = 60_000): Promise<string> {
    const { stdout } = await exec(this.qmdPath, args, { timeout: timeoutMs, encoding: "utf8" });
    return stdout;
  }

  private obsPath(file: string): string {
    return join(OBS_DIR, NAMESPACE, file);
  }

  async putObservation(key: string, body: string, opts?: { title?: string }): Promise<{ hash: string; created: boolean }> {
    await this.ensureCollection();
    const dir = join(OBS_DIR, NAMESPACE);
    await mkdir(dir, { recursive: true });
    const file = fileName(key, body);
    const path = this.obsPath(file);
    let created = true;
    try {
      await readFile(path, "utf8");
      created = false; // same content — idempotent rewrite
    } catch {
      /* new */
    }
    const front = ["---", `key: ${key}`, `title: ${opts?.title || key}`, `namespace: ${NAMESPACE}`, "---", ""].join("\n");
    await writeFile(path, front + body + "\n", { mode: 0o600 });
    // Index asynchronously; callers search later, not immediately after write.
    this.qmd(["update"]).catch(() => {});
    return { hash: contentHash(body), created };
  }

  async getObservation(key: string, _opts?: { namespace?: string }): Promise<ObservationRecord | null> {
    const dir = join(OBS_DIR, NAMESPACE);
    let files: string[] = [];
    try {
      files = await readdir(dir);
    } catch {
      return null;
    }
    for (const f of files) {
      if (!f.startsWith(key.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 48))) continue;
      const raw = await readFile(join(dir, f), "utf8");
      const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw);
      const front: Record<string, string> = {};
      if (m) for (const line of m[1].split("\n")) {
        const idx = line.indexOf(":");
        if (idx > 0) front[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
      const body = (m ? m[2] : raw).trim();
      return {
        key: front["key"] || key,
        title: front["title"] || key,
        body,
        namespace: front["namespace"] || NAMESPACE,
        created_at: "",
        updated_at: "",
      };
    }
    return null;
  }

  async deleteObservation(key: string): Promise<boolean> {
    const dir = join(OBS_DIR, NAMESPACE);
    let files: string[] = [];
    try {
      files = await readdir(dir);
    } catch {
      return false;
    }
    const prefix = key.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 48);
    let deleted = false;
    for (const f of files) {
      if (f.startsWith(prefix)) {
        await rm(join(dir, f));
        deleted = true;
      }
    }
    if (deleted) this.qmd(["update"]).catch(() => {});
    return deleted;
  }

  async listObservations(): Promise<{ key: string; title: string; updated_at: string }[]> {
    const dir = join(OBS_DIR, NAMESPACE);
    let files: string[] = [];
    try {
      files = await readdir(dir);
    } catch {
      return [];
    }
    const out: { key: string; title: string; updated_at: string }[] = [];
    for (const f of files) {
      const raw = await readFile(join(dir, f), "utf8");
      const m = /^---\n([\s\S]*?)\n---\n/.exec(raw);
      const front: Record<string, string> = {};
      if (m) for (const line of m[1].split("\n")) {
        const idx = line.indexOf(":");
        if (idx > 0) front[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
      const st = await (await import("node:fs/promises")).stat(join(dir, f));
      out.push({ key: front["key"] || f, title: front["title"] || f, updated_at: st.mtime.toISOString() });
    }
    return out;
  }

  async search(query: string, opts?: SearchOptions): Promise<SearchHit[]> {
    const limit = String(opts?.limit ?? 10);
    // Structured query document: hybrid by default; scope filters to a collection.
    const searches = opts?.mode === "lex"
      ? [{ type: "lex", query }]
      : opts?.mode === "vec"
        ? [{ type: "vec", query }]
        : [{ type: "lex", query }, { type: "vec", query }];
    const args = ["query", JSON.stringify({ searches }), "--json", "--limit", limit];
    if (opts?.scope) args.push("--collection", opts.scope);
    try {
      const out = await this.qmd(args, 120_000);
      const data = JSON.parse(out);
      const results = Array.isArray(data) ? data : data.results || [];
      // qmd's JSON hits carry `file` (qmd://Collection/path) + `line`; there is
      // no `collection`/`path` field. Map those through and honour `--limit`
      // client-side, since qmd ignores it for query results.
      const max = opts?.limit ?? 10;
      return results.slice(0, max).map((r: Record<string, unknown>) => {
        const file = String(r.file || r.path || "").replace(/^qmd:\/\//, "");
        const slash = file.indexOf("/");
        return {
          source: slash > 0 ? file.slice(0, slash) : "",
          path: slash > 0 ? file.slice(slash + 1) : file,
          title: String(r.title || file),
          line: typeof r.line === "number" ? r.line : undefined,
          score: Number(r.score ?? r.similarity ?? 0),
          snippet: String(r.snippet || r.text || "").slice(0, 500),
        };
      });
    } catch {
      return [];
    }
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      const out = await this.qmd(["status"], 30_000);
      const m = /Total:\s+(\d+) files indexed/.exec(out);
      return { ok: true, detail: `qmd local: ${m ? m[1] : "?"} docs indexed` };
    } catch (e) {
      return { ok: false, detail: String(e).slice(0, 200) };
    }
  }
}

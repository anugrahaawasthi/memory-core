/** Backend contract + shared types for memory-core. */

export type ObservationRecord = {
  key: string;
  title: string;
  body: string;
  namespace: string;
  created_at: string;
  updated_at: string;
};

export type SearchHit = {
  source: string; // collection or namespace
  path: string; // document path / memory key
  title: string;
  line?: number; // 1-based line of the snippet, when the backend knows it
  score: number; // 0..1 normalized
  snippet: string;
};

export type SearchOptions = {
  /** restrict to one collection (qmd-local) or namespace (qmd-pg) */
  scope?: string;
  /** hybrid = lexical + vector (default), lex = keywords only, vec = semantic only */
  mode?: "hybrid" | "lex" | "vec";
  limit?: number;
};

export type TimelineOptions = {
  scope?: string;
  since?: string; // ISO date
  until?: string;
  limit?: number;
};

/**
 * A memory backend provides observations (read/write KV with full text)
 * and search (over observations and/or indexed collections).
 * Implementations wrap qmd — the engine stays swappable.
 */
export interface MemoryBackend {
  readonly name: string;

  // ── observations ────────────────────────────────────────────────────────
  /** Store/replace an observation. Content-addressable; same body = same hash. */
  putObservation(key: string, body: string, opts?: { title?: string; namespace?: string }): Promise<{ hash: string; created: boolean }>;
  getObservation(key: string, opts?: { namespace?: string }): Promise<ObservationRecord | null>;
  deleteObservation(key: string, opts?: { namespace?: string }): Promise<boolean>;
  listObservations(opts?: { namespace?: string }): Promise<{ key: string; title: string; updated_at: string }[]>;

  // ── search ──────────────────────────────────────────────────────────────
  /** Hybrid search over observations + indexed collections. */
  search(query: string, opts?: SearchOptions): Promise<SearchHit[]>;

  // ── lifecycle ───────────────────────────────────────────────────────────
  health(): Promise<{ ok: boolean; detail: string }>;
}

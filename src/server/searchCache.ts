import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type {
  FetchedPage,
  ProviderUsage,
  SearchCacheStats,
  SearchProviderId,
  SearchResult,
  SourceInspectionStatus,
} from '../shared/types.ts';
import { DATA_DIR, SEARCH_CACHE_SQLITE_PATH } from './config.ts';

export class SearchCacheStore {
  private db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string = SEARCH_CACHE_SQLITE_PATH) {
    this.dbPath = path.resolve(dbPath);
    const parent = path.dirname(this.dbPath);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS search_cache (
        cache_key TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        query TEXT NOT NULL,
        results_json TEXT NOT NULL,
        retrieved_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_search_cache_expires ON search_cache (expires_at);

      CREATE TABLE IF NOT EXISTS page_cache (
        canonical_url TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        publisher TEXT,
        retrieved_text TEXT NOT NULL,
        published_at TEXT,
        retrieved_at TEXT NOT NULL,
        http_status INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        provider_used TEXT NOT NULL,
        extraction_status TEXT NOT NULL,
        passage_locations_json TEXT NOT NULL DEFAULT '[]',
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_page_cache_expires ON page_cache (expires_at);

      CREATE TABLE IF NOT EXISTS provider_usage (
        provider_id TEXT PRIMARY KEY,
        day_key TEXT NOT NULL,
        month_key TEXT NOT NULL,
        requests_today INTEGER NOT NULL DEFAULT 0,
        requests_month INTEGER NOT NULL DEFAULT 0,
        cache_hits INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        rate_limits INTEGER NOT NULL DEFAULT 0,
        credits_month INTEGER NOT NULL DEFAULT 0,
        last_success_at TEXT,
        last_error TEXT,
        last_error_at TEXT,
        cooldown_until TEXT,
        circuit_open_until TEXT
      );
    `);
  }

  public makeSearchKey(providerId: SearchProviderId, query: string, topic = 'general'): string {
    const normalized = `${providerId}::${topic}::${query.trim().toLowerCase().replace(/\s+/g, ' ')}`;
    return crypto.createHash('sha256').update(normalized).digest('hex');
  }

  public getCachedSearch(
    providerId: SearchProviderId,
    query: string,
    topic = 'general',
  ): { results: SearchResult[]; retrievedAt: string } | null {
    const key = this.makeSearchKey(providerId, query, topic);
    const row = this.db
      .prepare('SELECT results_json, retrieved_at, expires_at FROM search_cache WHERE cache_key = ?')
      .get(key) as { results_json: string; retrieved_at: string; expires_at: string } | undefined;

    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      this.db.prepare('DELETE FROM search_cache WHERE cache_key = ?').run(key);
      return null;
    }

    try {
      const results = JSON.parse(row.results_json) as SearchResult[];
      return {
        results: results.map((r) => ({ ...r, cached: true })),
        retrievedAt: row.retrieved_at,
      };
    } catch {
      return null;
    }
  }

  public setCachedSearch(
    providerId: SearchProviderId,
    query: string,
    results: SearchResult[],
    ttlMinutes: number,
    topic = 'general',
  ): void {
    const key = this.makeSearchKey(providerId, query, topic);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + Math.max(1, ttlMinutes) * 60_000);
    this.db
      .prepare(
        `INSERT INTO search_cache (cache_key, provider_id, query, results_json, retrieved_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           results_json = excluded.results_json,
           retrieved_at = excluded.retrieved_at,
           expires_at = excluded.expires_at`,
      )
      .run(
        key,
        providerId,
        query,
        JSON.stringify(results),
        now.toISOString(),
        expiresAt.toISOString(),
      );
  }

  public getCachedPage(canonicalUrl: string): FetchedPage | null {
    const row = this.db
      .prepare('SELECT * FROM page_cache WHERE canonical_url = ?')
      .get(canonicalUrl) as
      | {
          canonical_url: string;
          url: string;
          title: string;
          publisher: string | null;
          retrieved_text: string;
          published_at: string | null;
          retrieved_at: string;
          http_status: number;
          content_hash: string;
          provider_used: string;
          extraction_status: string;
          passage_locations_json: string;
          expires_at: string;
        }
      | undefined;

    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      this.db.prepare('DELETE FROM page_cache WHERE canonical_url = ?').run(canonicalUrl);
      return null;
    }

    let passageLocations: string[] = [];
    try {
      passageLocations = JSON.parse(row.passage_locations_json) as string[];
    } catch {
      passageLocations = [];
    }

    return {
      url: row.url,
      canonicalUrl: row.canonical_url,
      title: row.title,
      publisher: row.publisher ?? undefined,
      retrievedText: row.retrieved_text,
      publishedAt: row.published_at ?? undefined,
      retrievedAt: row.retrieved_at,
      httpStatus: row.http_status,
      contentHash: row.content_hash,
      providerUsed: row.provider_used,
      extractionStatus: row.extraction_status as SourceInspectionStatus,
      passageLocations,
      cached: true,
    };
  }

  public setCachedPage(page: FetchedPage, ttlHours: number): void {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + Math.max(1, ttlHours) * 3_600_000);
    this.db
      .prepare(
        `INSERT INTO page_cache (
           canonical_url, url, title, publisher, retrieved_text, published_at,
           retrieved_at, http_status, content_hash, provider_used, extraction_status,
           passage_locations_json, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(canonical_url) DO UPDATE SET
           url = excluded.url,
           title = excluded.title,
           publisher = excluded.publisher,
           retrieved_text = excluded.retrieved_text,
           published_at = excluded.published_at,
           retrieved_at = excluded.retrieved_at,
           http_status = excluded.http_status,
           content_hash = excluded.content_hash,
           provider_used = excluded.provider_used,
           extraction_status = excluded.extraction_status,
           passage_locations_json = excluded.passage_locations_json,
           expires_at = excluded.expires_at`,
      )
      .run(
        page.canonicalUrl,
        page.url,
        page.title,
        page.publisher ?? null,
        page.retrievedText,
        page.publishedAt ?? null,
        page.retrievedAt,
        page.httpStatus,
        page.contentHash,
        page.providerUsed,
        page.extractionStatus,
        JSON.stringify(page.passageLocations ?? []),
        expiresAt.toISOString(),
      );
  }

  private ensureProviderRow(providerId: SearchProviderId): {
    day_key: string;
    month_key: string;
    requests_today: number;
    requests_month: number;
    cache_hits: number;
    errors: number;
    rate_limits: number;
    credits_month: number;
    last_success_at: string | null;
    last_error: string | null;
    last_error_at: string | null;
    cooldown_until: string | null;
    circuit_open_until: string | null;
  } {
    const today = new Date().toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const existing = this.db
      .prepare('SELECT * FROM provider_usage WHERE provider_id = ?')
      .get(providerId) as
      | {
          day_key: string;
          month_key: string;
          requests_today: number;
          requests_month: number;
          cache_hits: number;
          errors: number;
          rate_limits: number;
          credits_month: number;
          last_success_at: string | null;
          last_error: string | null;
          last_error_at: string | null;
          cooldown_until: string | null;
          circuit_open_until: string | null;
        }
      | undefined;

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO provider_usage (provider_id, day_key, month_key) VALUES (?, ?, ?)`,
        )
        .run(providerId, today, month);
      return {
        day_key: today,
        month_key: month,
        requests_today: 0,
        requests_month: 0,
        cache_hits: 0,
        errors: 0,
        rate_limits: 0,
        credits_month: 0,
        last_success_at: null,
        last_error: null,
        last_error_at: null,
        cooldown_until: null,
        circuit_open_until: null,
      };
    }

    if (existing.day_key !== today || existing.month_key !== month) {
      const nextDayReqs = existing.day_key === today ? existing.requests_today : 0;
      const nextMonthReqs = existing.month_key === month ? existing.requests_month : 0;
      const nextCredits = existing.month_key === month ? existing.credits_month : 0;
      this.db
        .prepare(
          `UPDATE provider_usage
           SET day_key = ?, month_key = ?, requests_today = ?, requests_month = ?, credits_month = ?
           WHERE provider_id = ?`,
        )
        .run(today, month, nextDayReqs, nextMonthReqs, nextCredits, providerId);
      return {
        ...existing,
        day_key: today,
        month_key: month,
        requests_today: nextDayReqs,
        requests_month: nextMonthReqs,
        credits_month: nextCredits,
      };
    }

    return existing;
  }

  public recordRequestSuccess(providerId: SearchProviderId, credits = 0): void {
    this.ensureProviderRow(providerId);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE provider_usage
         SET requests_today = requests_today + 1,
             requests_month = requests_month + 1,
             credits_month = credits_month + ?,
             last_success_at = ?,
             cooldown_until = NULL,
             circuit_open_until = NULL
         WHERE provider_id = ?`,
      )
      .run(credits, now, providerId);
  }

  public recordCacheHit(providerId: SearchProviderId): void {
    this.ensureProviderRow(providerId);
    this.db
      .prepare(`UPDATE provider_usage SET cache_hits = cache_hits + 1 WHERE provider_id = ?`)
      .run(providerId);
  }

  public recordRequestError(
    providerId: SearchProviderId,
    message: string,
    options?: { isRateLimit?: boolean; cooldownUntil?: string; circuitOpenUntil?: string },
  ): void {
    this.ensureProviderRow(providerId);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE provider_usage
         SET requests_today = requests_today + 1,
             requests_month = requests_month + 1,
             errors = errors + 1,
             rate_limits = rate_limits + ?,
             last_error = ?,
             last_error_at = ?,
             cooldown_until = COALESCE(?, cooldown_until),
             circuit_open_until = COALESCE(?, circuit_open_until)
         WHERE provider_id = ?`,
      )
      .run(
        options?.isRateLimit ? 1 : 0,
        message.slice(0, 400),
        now,
        options?.cooldownUntil ?? null,
        options?.circuitOpenUntil ?? null,
        providerId,
      );
  }

  public clearCooldown(providerId: SearchProviderId): void {
    this.ensureProviderRow(providerId);
    this.db
      .prepare(
        `UPDATE provider_usage SET cooldown_until = NULL, circuit_open_until = NULL WHERE provider_id = ?`,
      )
      .run(providerId);
  }

  public getProviderUsage(
    providerId: SearchProviderId,
    requestsThisRun = 0,
    monthlyBudget?: number,
  ): ProviderUsage {
    const row = this.ensureProviderRow(providerId);
    const remaining =
      monthlyBudget !== undefined ? Math.max(0, monthlyBudget - row.credits_month) : undefined;
    return {
      providerId,
      requestsThisRun,
      requestsToday: row.requests_today,
      requestsThisMonth: row.requests_month,
      cacheHits: row.cache_hits,
      errors: row.errors,
      rateLimits: row.rate_limits,
      creditsUsedThisMonth: row.credits_month,
      monthlyBudget,
      remainingFreeCredits: remaining,
      lastSuccessAt: row.last_success_at ?? undefined,
      lastError: row.last_error ?? undefined,
      lastErrorAt: row.last_error_at ?? undefined,
      cooldownUntil: row.cooldown_until ?? undefined,
      circuitOpenUntil: row.circuit_open_until ?? undefined,
    };
  }

  public getStats(): SearchCacheStats {
    const now = new Date().toISOString();
    const totalSearch = (
      this.db.prepare('SELECT COUNT(*) as c FROM search_cache').get() as { c: number }
    ).c;
    const activeSearch = (
      this.db
        .prepare('SELECT COUNT(*) as c FROM search_cache WHERE expires_at > ?')
        .get(now) as { c: number }
    ).c;
    const totalPages = (
      this.db.prepare('SELECT COUNT(*) as c FROM page_cache').get() as { c: number }
    ).c;
    const activePages = (
      this.db
        .prepare('SELECT COUNT(*) as c FROM page_cache WHERE expires_at > ?')
        .get(now) as { c: number }
    ).c;
    let totalSizeBytes = 0;
    try {
      totalSizeBytes = fs.statSync(this.dbPath).size;
    } catch {
      totalSizeBytes = 0;
    }
    return {
      sqlitePath: path.relative(process.cwd(), this.dbPath) || this.dbPath,
      searchEntries: totalSearch,
      activeSearchEntries: activeSearch,
      pageEntries: totalPages,
      activePageEntries: activePages,
      totalSizeBytes,
    };
  }

  public clearExpired(): { removedSearch: number; removedPages: number } {
    const now = new Date().toISOString();
    const s = this.db.prepare('DELETE FROM search_cache WHERE expires_at <= ?').run(now);
    const p = this.db.prepare('DELETE FROM page_cache WHERE expires_at <= ?').run(now);
    return {
      removedSearch: Number(s.changes || 0),
      removedPages: Number(p.changes || 0),
    };
  }

  public clearAll(): void {
    this.db.exec('DELETE FROM search_cache; DELETE FROM page_cache;');
  }

  public createBackupFile(): string {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(DATA_DIR, `search-cache-backup-${stamp}.sqlite`);
    fs.copyFileSync(this.dbPath, backupPath);
    return backupPath;
  }

  public close(): void {
    this.db.close();
  }
}

export const searchCacheStore = new SearchCacheStore();

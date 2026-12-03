import type {
  DeduplicatedSource,
  EngineSettings,
  FetchedPage,
  ProviderDashboardItem,
  ProviderHealth,
  SearchProviderId,
  SearchQuery,
  SearchResult,
  StageNumber,
} from '../../shared/types.ts';
import { getEnvDefaultSettings } from '../config.ts';
import { searchCacheStore } from '../searchCache.ts';
import { canonicalizeUrl } from '../security.ts';
import { fetchPublicWebPage } from './directFetcher.ts';
import { ExaMcpProvider } from './exaMcp.ts';
import { FreeSearchMcpProvider } from './freeSearchMcp.ts';
import { SearxngMcpProvider } from './searxngMcp.ts';
import { TavilyRestProvider } from './tavilyRest.ts';
import { ProviderRequestError, type SearchProvider } from './types.ts';

function normalizeTitleTokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 2),
  );
}

function titleSimilarity(a: string, b: string): number {
  const ta = normalizeTitleTokens(a);
  const tb = normalizeTitleTokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) {
    if (tb.has(t)) inter += 1;
  }
  const minSize = Math.min(ta.size, tb.size);
  return inter / minSize;
}

// free-search-mcp and searxng-mcp share overlapping public metasearch engines,
// so two copies from the same URL or overlapping engine cluster do not count as independent corroboration.
function getCorroborationGroup(providerId: SearchProviderId): string {
  if (providerId === 'free-search-mcp' || providerId === 'searxng-mcp') {
    return 'local-metasearch';
  }
  return providerId;
}

export function deduplicateSearchResults(results: SearchResult[]): DeduplicatedSource[] {
  const byUrl = new Map<string, DeduplicatedSource>();
  const ordered: DeduplicatedSource[] = [];

  for (const r of results) {
    const canonical = r.canonicalUrl || canonicalizeUrl(r.url);
    if (!canonical) continue;

    const existingUrl = byUrl.get(canonical);
    if (existingUrl) {
      if (!existingUrl.providers.includes(r.providerId)) {
        existingUrl.providers.push(r.providerId);
        const groups = new Set(existingUrl.providers.map(getCorroborationGroup));
        existingUrl.independentGroupCount = groups.size;
      }
      if (r.snippet.length > existingUrl.snippet.length) {
        existingUrl.snippet = r.snippet;
      }
      continue;
    }

    // Also check same-domain near-identical title deduplication
    const nearDuplicate = ordered.find(
      (item) => item.domain === r.domain && titleSimilarity(item.title, r.title) >= 0.85,
    );
    if (nearDuplicate) {
      if (!nearDuplicate.providers.includes(r.providerId)) {
        nearDuplicate.providers.push(r.providerId);
        nearDuplicate.independentGroupCount = new Set(
          nearDuplicate.providers.map(getCorroborationGroup),
        ).size;
      }
      continue;
    }

    const entry: DeduplicatedSource = {
      canonicalUrl: canonical,
      url: r.url,
      domain: r.domain,
      title: r.title,
      snippet: r.snippet,
      publishedAt: r.publishedAt,
      retrievedAt: r.retrievedAt,
      providers: [r.providerId],
      independentGroupCount: 1,
      relevanceScore: r.relevanceScore,
    };
    byUrl.set(canonical, entry);
    ordered.push(entry);
  }

  return ordered;
}

export class SearchProviderManager {
  private settings: EngineSettings;
  private providers: Map<SearchProviderId, SearchProvider>;
  private healthCache = new Map<SearchProviderId, ProviderHealth>();
  private consecutiveFailures = new Map<SearchProviderId, number>();
  private cooldownUntil = new Map<SearchProviderId, number>();
  private circuitOpenUntil = new Map<SearchProviderId, number>();
  private activeConcurrency = new Map<SearchProviderId, number>();
  private runRequestCounts = new Map<SearchProviderId, number>();

  private readonly maxConcurrentPerProvider = 3;
  private readonly circuitFailureThreshold = 3;

  constructor(initialSettings?: EngineSettings) {
    this.settings = initialSettings ?? getEnvDefaultSettings();

    const freeSearch = new FreeSearchMcpProvider(() => this.settings.runtime_mode);
    const searxng = new SearxngMcpProvider(() => this.settings.runtime_mode);
    const exa = new ExaMcpProvider();
    const tavily = new TavilyRestProvider(
      () => this.settings.tavily_monthly_budget,
      () => this.settings.allow_paid_search,
    );

    freeSearch.enabled = this.settings.provider_enabled['free-search-mcp'] ?? true;
    searxng.enabled = this.settings.provider_enabled['searxng-mcp'] ?? true;
    exa.enabled = this.settings.provider_enabled['exa-mcp'] ?? true;
    tavily.enabled =
      (this.settings.provider_enabled.tavily ?? true) && tavily.isConfigured();

    this.providers = new Map<SearchProviderId, SearchProvider>([
      ['free-search-mcp', freeSearch],
      ['searxng-mcp', searxng],
      ['exa-mcp', exa],
      ['tavily', tavily],
    ]);
  }

  public updateSettings(next: EngineSettings): void {
    this.settings = next;
    for (const [id, provider] of this.providers.entries()) {
      provider.enabled = Boolean(next.provider_enabled[id]);
    }
  }

  public resetRunCounters(): void {
    this.runRequestCounts.clear();
  }

  public setProviderEnabled(id: SearchProviderId, enabled: boolean): void {
    const provider = this.providers.get(id);
    if (!provider) return;
    provider.enabled = enabled;
    this.settings.provider_enabled[id] = enabled;
  }

  private isInCooldownOrCircuit(id: SearchProviderId): { blocked: boolean; reason?: string } {
    const now = Date.now();
    const circuit = this.circuitOpenUntil.get(id);
    if (circuit && circuit > now) {
      const secs = Math.ceil((circuit - now) / 1000);
      return { blocked: true, reason: `Circuit breaker open (${secs}s remaining)` };
    }
    const cd = this.cooldownUntil.get(id);
    if (cd && cd > now) {
      const secs = Math.ceil((cd - now) / 1000);
      return { blocked: true, reason: `Provider in cooldown (${secs}s remaining)` };
    }
    return { blocked: false };
  }

  private getOrderedEligibleProviders(preferred?: SearchProviderId[]): SearchProvider[] {
    const baseOrder = this.settings.provider_priority;
    const seen = new Set<SearchProviderId>();
    const list: SearchProvider[] = [];

    for (const id of [...(preferred ?? []), ...baseOrder]) {
      if (seen.has(id)) continue;
      seen.add(id);
      const p = this.providers.get(id);
      if (!p) continue;
      if (!p.enabled || !p.isConfigured()) continue;
      if (p.localOnly && this.settings.runtime_mode === 'preview') continue;
      if (this.isInCooldownOrCircuit(id).blocked) continue;
      list.push(p);
    }

    return list;
  }

  private async runWithGuard<T>(
    provider: SearchProvider,
    fn: () => Promise<T>,
  ): Promise<T> {
    const active = this.activeConcurrency.get(provider.id) ?? 0;
    if (active >= this.maxConcurrentPerProvider) {
      throw new ProviderRequestError(
        `${provider.name} reached max concurrent requests (${this.maxConcurrentPerProvider}).`,
        { isRateLimit: true },
      );
    }

    this.activeConcurrency.set(provider.id, active + 1);
    this.runRequestCounts.set(provider.id, (this.runRequestCounts.get(provider.id) ?? 0) + 1);

    const maxRetries = this.settings.max_search_retries;
    let lastError: unknown;

    try {
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        try {
          const result = await fn();
          this.consecutiveFailures.set(provider.id, 0);
          this.cooldownUntil.delete(provider.id);
          this.circuitOpenUntil.delete(provider.id);
          searchCacheStore.recordRequestSuccess(
            provider.id,
            provider.id === 'tavily' ? 1 : 0,
          );
          return result;
        } catch (err) {
          lastError = err;
          const reqErr =
            err instanceof ProviderRequestError
              ? err
              : new ProviderRequestError(err instanceof Error ? err.message : String(err));

          if (reqErr.isRateLimit) {
            const backoffMs =
              reqErr.retryAfterMs ?? Math.min(120_000, 15_000 * (attempt + 1));
            const cdIso = new Date(Date.now() + backoffMs).toISOString();
            this.cooldownUntil.set(provider.id, Date.now() + backoffMs);
            searchCacheStore.recordRequestError(provider.id, reqErr.message, {
              isRateLimit: true,
              cooldownUntil: cdIso,
            });
            // Do not hammer rate-limited services
            throw reqErr;
          }

          const failures = (this.consecutiveFailures.get(provider.id) ?? 0) + 1;
          this.consecutiveFailures.set(provider.id, failures);
          let circuitIso: string | undefined;
          if (failures >= this.circuitFailureThreshold) {
            const circuitMs = 120_000;
            this.circuitOpenUntil.set(provider.id, Date.now() + circuitMs);
            circuitIso = new Date(Date.now() + circuitMs).toISOString();
          }

          searchCacheStore.recordRequestError(provider.id, reqErr.message, {
            circuitOpenUntil: circuitIso,
          });

          if (reqErr.unavailable || attempt >= maxRetries) {
            throw reqErr;
          }

          const jitter = Math.floor(Math.random() * 400);
          const delayMs = 600 * Math.pow(2, attempt) + jitter;
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    } finally {
      const current = this.activeConcurrency.get(provider.id) ?? 1;
      this.activeConcurrency.set(provider.id, Math.max(0, current - 1));
    }
  }

  public async searchSingleProvider(
    providerId: SearchProviderId,
    query: SearchQuery,
  ): Promise<{ results: SearchResult[]; cached: boolean }> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new Error(`Unknown search provider: ${providerId}`);
    }
    if (!provider.enabled) {
      throw new ProviderRequestError(`${provider.name} is manually disabled.`, { unavailable: true });
    }
    if (!provider.isConfigured()) {
      throw new ProviderRequestError(`${provider.name} is not configured.`, { unavailable: true });
    }
    if (provider.localOnly && this.settings.runtime_mode === 'preview') {
      throw new ProviderRequestError(
        `${provider.name} is a local-only service unavailable in preview mode.`,
        { unavailable: true },
      );
    }

    const topic = query.topic ?? 'general';
    if (!query.forceRefresh) {
      const cached = searchCacheStore.getCachedSearch(providerId, query.query, topic);
      if (cached) {
        searchCacheStore.recordCacheHit(providerId);
        return { results: cached.results, cached: true };
      }
    }

    const res = await this.runWithGuard(provider, () => provider.search(query));
    searchCacheStore.setCachedSearch(
      providerId,
      query.query,
      res.results,
      this.settings.search_cache_ttl_minutes,
      topic,
    );
    return { results: res.results, cached: false };
  }

  /**
   * Stage-aware multi-provider search & failover:
   * - Stage 1 (Discovery): Primary provider first, supplemental fallback only if <3 results or primary fails.
   * - Stage 2 (Verification): Queries up to 2 distinct independent provider routes when available.
   * - Stage 6 (Final Audit): Used as fallback if direct original source fetch fails.
   */
  public async searchForStage(
    stage: StageNumber,
    query: SearchQuery,
  ): Promise<{
    sources: DeduplicatedSource[];
    providersUsed: SearchProviderId[];
    cacheHits: number;
    errors: Array<{ providerId: SearchProviderId; error: string }>;
  }> {
    const eligible = this.getOrderedEligibleProviders(query.preferredProviders);
    if (eligible.length === 0) {
      throw new ProviderRequestError(
        'No eligible search providers are currently available (all are disabled, unconfigured, local-unavailable in preview mode, or cooling down).',
        { unavailable: true },
      );
    }

    const wantDistinctRoutes = stage === 2 ? 2 : 1;
    const rawResults: SearchResult[] = [];
    const providersUsed: SearchProviderId[] = [];
    const errors: Array<{ providerId: SearchProviderId; error: string }> = [];
    let cacheHits = 0;

    for (const provider of eligible) {
      try {
        const res = await this.searchSingleProvider(provider.id, {
          ...query,
          forceRefresh: query.forceRefresh || stage === 6,
        });
        providersUsed.push(provider.id);
        if (res.cached) cacheHits += 1;
        rawResults.push(...res.results);

        const dedupedSoFar = deduplicateSearchResults(rawResults);
        const independentGroups = new Set(providersUsed.map(getCorroborationGroup)).size;
        if (independentGroups >= wantDistinctRoutes && dedupedSoFar.length >= 3) {
          break;
        }
      } catch (err) {
        errors.push({
          providerId: provider.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (providersUsed.length === 0 && errors.length > 0) {
      throw new ProviderRequestError(
        `All eligible search providers failed: ${errors.map((e) => `${e.providerId}: ${e.error}`).join('; ')}`,
      );
    }

    return {
      sources: deduplicateSearchResults(rawResults),
      providersUsed,
      cacheHits,
      errors,
    };
  }

  public async fetchPage(
    url: string,
    options?: { forceRefresh?: boolean; preferredProvider?: SearchProviderId },
  ): Promise<FetchedPage> {
    const canonical = canonicalizeUrl(url);
    if (canonical && !options?.forceRefresh) {
      const cached = searchCacheStore.getCachedPage(canonical);
      if (cached) {
        return cached;
      }
    }

    // Prefer direct SSRF-safe HTTP/HTTPS retrieval of the original document
    const directPage = await fetchPublicWebPage(url, 'direct-http');
    if (directPage.extractionStatus === 'retrieved') {
      searchCacheStore.setCachedPage(directPage, this.settings.page_cache_ttl_hours);
      return directPage;
    }

    // Fallback to eligible search provider page-fetch tool if direct HTTP failed/blocked by bot filter
    const eligible = this.getOrderedEligibleProviders(
      options?.preferredProvider ? [options.preferredProvider] : undefined,
    );
    for (const provider of eligible) {
      try {
        const page = await this.runWithGuard(provider, () => provider.fetchPage(url));
        if (page.extractionStatus === 'retrieved') {
          searchCacheStore.setCachedPage(page, this.settings.page_cache_ttl_hours);
          return page;
        }
      } catch {
        // Try next eligible provider
      }
    }

    return directPage;
  }

  public async testProviderConnection(id: SearchProviderId): Promise<ProviderHealth> {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new Error(`Unknown provider: ${id}`);
    }
    const health = await provider.healthCheck();
    this.healthCache.set(id, health);
    if (health.status === 'Connected') {
      this.consecutiveFailures.set(id, 0);
      this.cooldownUntil.delete(id);
      this.circuitOpenUntil.delete(id);
      searchCacheStore.clearCooldown(id);
    }
    return health;
  }

  public async healthCheckAll(): Promise<ProviderHealth[]> {
    const checks = await Promise.all(
      [...this.providers.keys()].map((id) => this.testProviderConnection(id)),
    );
    return checks;
  }

  public async getDashboardItems(): Promise<ProviderDashboardItem[]> {
    const orderedIds: SearchProviderId[] = [
      ...this.settings.provider_priority,
      ...([...this.providers.keys()].filter(
        (id) => !this.settings.provider_priority.includes(id),
      )),
    ];

    const items: ProviderDashboardItem[] = [];
    for (let idx = 0; idx < orderedIds.length; idx += 1) {
      const id = orderedIds[idx];
      const provider = this.providers.get(id);
      if (!provider) continue;

      const usage = await provider.getUsage(this.runRequestCounts.get(id) ?? 0);
      let health = this.healthCache.get(id);

      if (!health) {
        const checkedAt = new Date().toISOString();
        if (!provider.enabled) {
          health = {
            providerId: id,
            status: provider.isConfigured() ? 'Unavailable' : 'Not Configured',
            message: 'Provider is manually disabled.',
            checkedAt,
          };
        } else if (provider.localOnly && this.settings.runtime_mode === 'preview') {
          health = {
            providerId: id,
            status: 'Unavailable',
            message: 'Local-only service cannot be reached in hosted preview mode.',
            checkedAt,
          };
        } else if (!provider.isConfigured()) {
          health = {
            providerId: id,
            status: 'Not Configured',
            message: `Set ${id === 'tavily' ? 'TAVILY_API_KEY' : id === 'free-search-mcp' ? 'FREE_SEARCH_MCP_URL' : 'SEARXNG_MCP_URL'} in .env to enable.`,
            checkedAt,
          };
        } else {
          health = {
            providerId: id,
            status: 'Unavailable',
            message: 'Configured — click "Test Connection" to verify live status.',
            checkedAt,
          };
        }
      }

      // Reflect active cooldown or circuit breaker honestly
      const now = Date.now();
      const cd = this.cooldownUntil.get(id);
      const circuit = this.circuitOpenUntil.get(id);
      if (cd && cd > now) {
        health = {
          ...health,
          status: 'Cooldown',
          message: `Cooling down (${Math.ceil((cd - now) / 1000)}s remaining).`,
        };
      } else if (circuit && circuit > now) {
        health = {
          ...health,
          status: 'Error',
          message: `Circuit breaker open after repeated errors (${Math.ceil((circuit - now) / 1000)}s remaining).`,
        };
      } else if (usage.remainingFreeCredits !== undefined && usage.remainingFreeCredits <= 0 && !this.settings.allow_paid_search) {
        health = {
          ...health,
          status: 'Rate Limited',
          message: `Free monthly budget (${usage.monthlyBudget}) exhausted.`,
        };
      }

      items.push({
        id: provider.id,
        name: provider.name,
        type: provider.type,
        enabled: provider.enabled,
        localOnly: provider.localOnly,
        configured: provider.isConfigured(),
        priority: idx + 1,
        endpointSummary: provider.getEndpointSummary(),
        health,
        usage: {
          ...usage,
          cooldownUntil: cd && cd > now ? new Date(cd).toISOString() : usage.cooldownUntil,
          circuitOpenUntil:
            circuit && circuit > now ? new Date(circuit).toISOString() : usage.circuitOpenUntil,
        },
        setupInstructions: provider.getSetupInstructions(),
      });
    }

    return items;
  }
}

export const searchProviderManager = new SearchProviderManager();

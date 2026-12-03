import crypto from 'crypto';
import type {
  FetchedPage,
  ProviderHealth,
  ProviderUsage,
  SearchQuery,
  SearchResponse,
  SearchResult,
} from '../../shared/types.ts';
import { getServerSecrets } from '../config.ts';
import { searchCacheStore } from '../searchCache.ts';
import { assertSafePublicUrl, canonicalizeUrl } from '../security.ts';
import { extractDomain, parseRetryAfterMs, ProviderRequestError, type SearchProvider } from './types.ts';

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
const TAVILY_EXTRACT_URL = 'https://api.tavily.com/extract';

export class TavilyRestProvider implements SearchProvider {
  public readonly id = 'tavily' as const;
  public readonly name = 'Tavily API (Optional Hosted Fallback)';
  public readonly type = 'rest' as const;
  public readonly localOnly = false;
  public enabled = false;

  private getMonthlyBudget: () => number;
  private getAllowPaidSearch: () => boolean;

  constructor(getMonthlyBudget: () => number, getAllowPaidSearch: () => boolean) {
    this.getMonthlyBudget = getMonthlyBudget;
    this.getAllowPaidSearch = getAllowPaidSearch;
    this.enabled = Boolean(getServerSecrets().tavilyApiKey);
  }

  public isConfigured(): boolean {
    return Boolean(getServerSecrets().tavilyApiKey);
  }

  public getEndpointSummary(): string {
    const budget = this.getMonthlyBudget();
    return this.isConfigured()
      ? `https://api.tavily.com (Configured, ${budget} free credits/mo budget)`
      : 'Not configured (set TAVILY_API_KEY in .env to enable)';
  }

  public getSetupInstructions(): string[] {
    return [
      'Create a free Tavily account at https://www.tavily.com/ (1,000 free API credits/month, no credit card required).',
      'Set TAVILY_API_KEY in .env (or AI Studio Secrets) — keys remain server-side only.',
      'Adjust TAVILY_MONTHLY_BUDGET if desired (default 1000). With ALLOW_PAID_SEARCH=false, the engine stops automatically when free credits are exhausted.',
    ];
  }

  private assertWithinFreeBudget(neededCredits = 1): string {
    const key = getServerSecrets().tavilyApiKey;
    if (!key) {
      throw new ProviderRequestError('TAVILY_API_KEY is not configured.', {
        unavailable: true,
      });
    }
    const budget = this.getMonthlyBudget();
    const usage = searchCacheStore.getProviderUsage(this.id, 0, budget);
    if (!this.getAllowPaidSearch() && usage.creditsUsedThisMonth + neededCredits > budget) {
      throw new ProviderRequestError(
        `Tavily monthly free-credit budget (${budget}) exhausted (${usage.creditsUsedThisMonth} used). Paid fallback is blocked.`,
        { isRateLimit: true, status: 429 },
      );
    }
    return key;
  }

  public async search(query: SearchQuery): Promise<SearchResponse> {
    const apiKey = this.assertWithinFreeBudget(1);
    const retrievedAt = new Date().toISOString();

    const res = await fetch(TAVILY_SEARCH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: query.query,
        search_depth: 'basic',
        topic: query.topic === 'news' ? 'news' : 'general',
        max_results: Math.min(10, Math.max(1, query.maxResults ?? 6)),
        include_raw_content: false,
      }),
    });

    if (res.status === 429) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      throw new ProviderRequestError('Tavily rate limit reached (HTTP 429).', {
        status: 429,
        isRateLimit: true,
        retryAfterMs,
      });
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new ProviderRequestError(`Tavily API error (${res.status}): ${errText.slice(0, 200)}`, {
        status: res.status,
      });
    }

    const json = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
        score?: number;
        published_date?: string;
      }>;
    };

    const results: SearchResult[] = [];
    for (const item of json.results ?? []) {
      if (!item?.url) continue;
      const canonical = canonicalizeUrl(item.url);
      if (!canonical) continue;
      results.push({
        providerId: this.id,
        query: query.query,
        title: (item.title || extractDomain(canonical)).trim(),
        url: item.url,
        canonicalUrl: canonical,
        domain: extractDomain(canonical),
        snippet: (item.content || '').trim().slice(0, 750),
        publishedAt: item.published_date || undefined,
        retrievedAt,
        relevanceScore: typeof item.score === 'number' ? item.score : undefined,
      });
    }

    return {
      providerId: this.id,
      query: query.query,
      results,
      cached: false,
      retrievedAt,
    };
  }

  public async fetchPage(url: string): Promise<FetchedPage> {
    const retrievedAt = new Date().toISOString();
    let canonicalUrl = url;
    try {
      const safe = await assertSafePublicUrl(url);
      canonicalUrl = safe.canonicalUrl;
      const apiKey = this.assertWithinFreeBudget(1);

      const res = await fetch(TAVILY_EXTRACT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          urls: [canonicalUrl],
          extract_depth: 'basic',
          format: 'text',
        }),
      });

      if (res.status === 429) {
        const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
        throw new ProviderRequestError('Tavily extract rate limit (HTTP 429).', {
          status: 429,
          isRateLimit: true,
          retryAfterMs,
        });
      }

      if (!res.ok) {
        throw new ProviderRequestError(`Tavily extract error (${res.status})`, { status: res.status });
      }

      const json = (await res.json()) as {
        results?: Array<{ url?: string; raw_content?: string }>;
      };
      const text = (json.results?.[0]?.raw_content || '').trim().slice(0, 15000);
      return {
        url,
        canonicalUrl,
        title: extractDomain(canonicalUrl),
        retrievedText: text,
        retrievedAt,
        httpStatus: text ? 200 : 404,
        contentHash: text ? crypto.createHash('sha256').update(text).digest('hex') : '',
        providerUsed: this.id,
        extractionStatus: text.length >= 40 ? 'retrieved' : 'inaccessible',
      };
    } catch (err) {
      return {
        url,
        canonicalUrl,
        title: extractDomain(url) || url,
        retrievedText: '',
        retrievedAt,
        httpStatus: 0,
        contentHash: '',
        providerUsed: this.id,
        extractionStatus: 'inaccessible',
        error: err instanceof Error ? err.message : 'Tavily extraction failed.',
      };
    }
  }

  public async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    if (!this.isConfigured()) {
      return {
        providerId: this.id,
        status: 'Not Configured',
        message: 'Optional provider disabled until TAVILY_API_KEY is configured.',
        checkedAt,
      };
    }

    const budget = this.getMonthlyBudget();
    const usage = searchCacheStore.getProviderUsage(this.id, 0, budget);
    if (!this.getAllowPaidSearch() && usage.creditsUsedThisMonth >= budget) {
      return {
        providerId: this.id,
        status: 'Rate Limited',
        message: `Monthly free-credit budget (${budget}) exhausted.`,
        checkedAt,
      };
    }

    const start = Date.now();
    try {
      await this.search({ query: 'Trivia Engine connectivity check', maxResults: 1 });
      searchCacheStore.recordRequestSuccess(this.id, 1);
      return {
        providerId: this.id,
        status: 'Connected',
        message: 'Tavily REST API verified (1 credit consumed).',
        checkedAt,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      const e = err instanceof ProviderRequestError ? err : new ProviderRequestError(String(err));
      return {
        providerId: this.id,
        status: e.isRateLimit ? 'Rate Limited' : 'Error',
        message: e.message,
        checkedAt,
        latencyMs: Date.now() - start,
      };
    }
  }

  public async getUsage(requestsThisRun = 0): Promise<ProviderUsage> {
    return searchCacheStore.getProviderUsage(this.id, requestsThisRun, this.getMonthlyBudget());
  }
}

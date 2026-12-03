import crypto from 'crypto';
import type {
  FetchedPage,
  ProviderHealth,
  ProviderUsage,
  RuntimeMode,
  SearchQuery,
  SearchResponse,
  SearchResult,
} from '../../shared/types.ts';
import { getServerSecrets } from '../config.ts';
import { searchCacheStore } from '../searchCache.ts';
import { canonicalizeUrl, validateMcpEndpointUrl } from '../security.ts';
import { fetchPublicWebPage } from './directFetcher.ts';
import { extractMcpToolText, withMcpClient, type DiscoveredMcpTool } from './mcpHelper.ts';
import { extractDomain, ProviderRequestError, type SearchProvider } from './types.ts';

function parseSearxngText(
  rawText: string,
  query: string,
  retrievedAt: string,
): SearchResult[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { results?: unknown }).results)
        ? (parsed as { results: unknown[] }).results
        : null;
    if (list) {
      const results: SearchResult[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const url = String(obj.url || obj.link || '');
        const canonical = canonicalizeUrl(url);
        if (!canonical) continue;
        results.push({
          providerId: 'searxng-mcp',
          query,
          title: String(obj.title || canonical).trim(),
          url,
          canonicalUrl: canonical,
          domain: extractDomain(canonical),
          snippet: String(obj.content || obj.snippet || '').trim(),
          publishedAt: typeof obj.publishedDate === 'string' ? obj.publishedDate : undefined,
          retrievedAt,
          relevanceScore: typeof obj.score === 'number' ? obj.score : undefined,
        });
      }
      if (results.length > 0) return results;
    }
  } catch {
    // Fall back to structured text parsing
  }

  const results: SearchResult[] = [];
  const seen = new Set<string>();
  const urlRegex = /https?:\/\/[^\s)\]>"]+/g;
  for (const block of trimmed.split(/\n{2,}/)) {
    const urls = block.match(urlRegex);
    if (!urls?.length) continue;
    const url = urls[0].replace(/[.,;]+$/, '');
    const canonical = canonicalizeUrl(url);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);

    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const titleLine = lines.find((l) => !l.startsWith('http')) || canonical;
    const title = titleLine.replace(/^#+\s*|^\d+\.\s*|^Title:\s*/i, '').trim();
    const snippet = lines
      .filter((l) => l !== titleLine && !l.startsWith('URL:'))
      .join(' ')
      .replace(urlRegex, '')
      .trim()
      .slice(0, 600);

    results.push({
      providerId: 'searxng-mcp',
      query,
      title: title || extractDomain(canonical),
      url,
      canonicalUrl: canonical,
      domain: extractDomain(canonical),
      snippet,
      retrievedAt,
    });
  }
  return results;
}

export class SearxngMcpProvider implements SearchProvider {
  public readonly id = 'searxng-mcp' as const;
  public readonly name = 'SearXNG MCP (Local Metasearch)';
  public readonly type = 'mcp' as const;
  public readonly localOnly = true;
  public enabled = true;

  private getRuntimeMode: () => RuntimeMode;

  constructor(getRuntimeMode: () => RuntimeMode) {
    this.getRuntimeMode = getRuntimeMode;
  }

  public isConfigured(): boolean {
    return Boolean(getServerSecrets().searxngMcpUrl);
  }

  public getEndpointSummary(): string {
    return getServerSecrets().searxngMcpUrl || 'Not configured (Docker local: http://127.0.0.1:8889/mcp)';
  }

  public getSetupInstructions(): string[] {
    return [
      'Start SearXNG (port 8888) and the SearXNG MCP HTTP service (port 8889) locally via Docker Compose v2 + Node.js 22+.',
      'Reference repository: https://github.com/shoutsid/searxng-mcp',
      'Set APP_RUNTIME_MODE=local and SEARXNG_MCP_URL to the exact Streamable HTTP MCP URL exposed by your local SearXNG MCP setup.',
      'Note: SearXNG aggregates public engines that may overlap with free-search-mcp; duplicate URLs are deduplicated automatically.',
    ];
  }

  private getConnectionUrl(): string {
    const secrets = getServerSecrets();
    const runtimeMode = this.getRuntimeMode();
    if (!secrets.searxngMcpUrl) {
      throw new ProviderRequestError('SEARXNG_MCP_URL is not configured.', {
        unavailable: true,
      });
    }
    const validation = validateMcpEndpointUrl(secrets.searxngMcpUrl, runtimeMode, true);
    if (!validation.ok) {
      throw new ProviderRequestError(validation.reason || 'Local SearXNG MCP unavailable.', {
        unavailable: true,
      });
    }
    return secrets.searxngMcpUrl;
  }

  private pickSearchTool(tools: DiscoveredMcpTool[]): DiscoveredMcpTool | undefined {
    return (
      tools.find((t) => t.name === 'searxng_web_search') ||
      tools.find((t) => t.name === 'search') ||
      tools.find((t) => t.name.toLowerCase().includes('search'))
    );
  }

  private pickFetchTool(tools: DiscoveredMcpTool[]): DiscoveredMcpTool | undefined {
    return (
      tools.find((t) => t.name.toLowerCase().includes('web_url_read')) ||
      tools.find((t) => t.name.toLowerCase().includes('fetch')) ||
      tools.find((t) => t.name.toLowerCase().includes('read'))
    );
  }

  public async search(query: SearchQuery): Promise<SearchResponse> {
    const endpointUrl = this.getConnectionUrl();
    const retrievedAt = new Date().toISOString();
    return withMcpClient({ endpointUrl }, async (client, tools) => {
      const searchTool = this.pickSearchTool(tools);
      if (!searchTool) {
        throw new ProviderRequestError(
          `Connected to SearXNG MCP, but no search tool was exposed (found: ${tools.map((t) => t.name).join(', ') || 'none'}).`,
        );
      }
      const props = searchTool.inputSchema?.properties ?? {};
      const args: Record<string, unknown> = { query: query.query };
      if ('categories' in props && query.topic && query.topic !== 'general') {
        args.categories = query.topic === 'news' ? 'news' : 'science';
      }
      if ('max_results' in props && query.maxResults) args.max_results = query.maxResults;
      if ('limit' in props && query.maxResults) args.limit = query.maxResults;

      const res = await client.callTool({ name: searchTool.name, arguments: args });
      const text = extractMcpToolText(res);
      return {
        providerId: this.id,
        query: query.query,
        results: parseSearxngText(text, query.query, retrievedAt).slice(0, query.maxResults ?? 8),
        cached: false,
        retrievedAt,
      };
    });
  }

  public async fetchPage(url: string): Promise<FetchedPage> {
    const direct = await fetchPublicWebPage(url, this.id);
    if (direct.extractionStatus === 'retrieved' || !this.isConfigured()) {
      return direct;
    }

    try {
      const endpointUrl = this.getConnectionUrl();
      const retrievedAt = new Date().toISOString();
      return await withMcpClient({ endpointUrl }, async (client, tools) => {
        const fetchTool = this.pickFetchTool(tools);
        if (!fetchTool) return direct;
        const props = fetchTool.inputSchema?.properties ?? {};
        const args: Record<string, unknown> = 'url' in props ? { url } : { urls: [url] };
        const res = await client.callTool({ name: fetchTool.name, arguments: args });
        const text = extractMcpToolText(res);
        if (!text) return direct;
        return {
          url,
          canonicalUrl: canonicalizeUrl(url) || url,
          title: extractDomain(url),
          retrievedText: text.slice(0, 15000),
          retrievedAt,
          httpStatus: 200,
          contentHash: crypto.createHash('sha256').update(text).digest('hex'),
          providerUsed: this.id,
          extractionStatus: 'retrieved',
        };
      });
    } catch {
      return direct;
    }
  }

  public async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    const runtimeMode = this.getRuntimeMode();
    if (!this.isConfigured()) {
      return {
        providerId: this.id,
        status: runtimeMode === 'preview' ? 'Unavailable' : 'Not Configured',
        message:
          runtimeMode === 'preview'
            ? 'Local-only SearXNG MCP server is unavailable in hosted preview mode.'
            : 'Set SEARXNG_MCP_URL in .env to connect local SearXNG MCP.',
        checkedAt,
      };
    }

    const start = Date.now();
    try {
      const endpointUrl = this.getConnectionUrl();
      return await withMcpClient({ endpointUrl, timeoutMs: 8000 }, async (_client, tools) => ({
        providerId: this.id,
        status: 'Connected',
        message: `Connected to SearXNG MCP (${tools.length} tools discovered).`,
        checkedAt,
        latencyMs: Date.now() - start,
        discoveredTools: tools.map((t) => t.name),
      }));
    } catch (err) {
      const e = err instanceof ProviderRequestError ? err : new ProviderRequestError(String(err));
      return {
        providerId: this.id,
        status: e.isRateLimit ? 'Rate Limited' : e.unavailable ? 'Unavailable' : 'Error',
        message: e.message,
        checkedAt,
        latencyMs: Date.now() - start,
      };
    }
  }

  public async getUsage(requestsThisRun = 0): Promise<ProviderUsage> {
    return searchCacheStore.getProviderUsage(this.id, requestsThisRun);
  }
}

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

function parseGenericSearchText(
  rawText: string,
  providerId: 'free-search-mcp' | 'searxng-mcp',
  query: string,
  retrievedAt: string,
): SearchResult[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // Try JSON array or { results: [...] } first
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { results?: unknown }).results)
        ? (parsed as { results: unknown[] }).results
        : null;
    if (list) {
      const mapped: SearchResult[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const url = typeof obj.url === 'string' ? obj.url : typeof obj.link === 'string' ? obj.link : '';
        const canonical = canonicalizeUrl(url);
        if (!canonical) continue;
        mapped.push({
          providerId,
          query,
          title: String(obj.title || canonical).trim(),
          url,
          canonicalUrl: canonical,
          domain: extractDomain(canonical),
          snippet: String(obj.snippet || obj.content || obj.description || '').trim(),
          publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt : undefined,
          retrievedAt,
        });
      }
      if (mapped.length > 0) return mapped;
    }
  } catch {
    // Fall back to line/markdown parsing
  }

  const results: SearchResult[] = [];
  const seen = new Set<string>();
  const urlRegex = /https?:\/\/[^\s)\]>"]+/g;
  const blocks = trimmed.split(/\n{2,}/);

  for (const block of blocks) {
    const urls = block.match(urlRegex);
    if (!urls || urls.length === 0) continue;
    const url = urls[0].replace(/[.,;]+$/, '');
    const canonical = canonicalizeUrl(url);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);

    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const titleLine = lines.find((l) => !l.startsWith('http')) || canonical;
    const title = titleLine.replace(/^#+\s*|^\d+\.\s*|^Title:\s*/i, '').replace(/\[|\]\([^)]+\)/g, '').trim();
    const snippet = lines
      .filter((l) => l !== titleLine && !l.startsWith('URL:'))
      .join(' ')
      .replace(urlRegex, '')
      .trim()
      .slice(0, 600);

    results.push({
      providerId,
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

export class FreeSearchMcpProvider implements SearchProvider {
  public readonly id = 'free-search-mcp' as const;
  public readonly name = 'free-search-mcp (Local Primary)';
  public readonly type = 'mcp' as const;
  public readonly localOnly = true;
  public enabled = true;

  private getRuntimeMode: () => RuntimeMode;

  constructor(getRuntimeMode: () => RuntimeMode) {
    this.getRuntimeMode = getRuntimeMode;
  }

  public isConfigured(): boolean {
    return Boolean(getServerSecrets().freeSearchMcpUrl);
  }

  public getEndpointSummary(): string {
    return getServerSecrets().freeSearchMcpUrl || 'Not configured (default local: http://127.0.0.1:8000/mcp)';
  }

  public getSetupInstructions(): string[] {
    return [
      'Install uv, then run free-search-mcp with: uvx free-search-mcp --transport streamable-http --host 127.0.0.1 --port 8000 (https://github.com/sweetcornna/free-search-mcp).',
      'The default Streamable HTTP endpoint is http://127.0.0.1:8000/mcp.',
      'Set APP_RUNTIME_MODE=local and FREE_SEARCH_MCP_URL=http://127.0.0.1:8000/mcp in .env (verify the exact MCP path printed by your installed server).',
      'Note: The trivia model can invoke search and source reading tools only; arbitrary exec is blocked.',
    ];
  }

  private getConnectionConfig() {
    const secrets = getServerSecrets();
    const runtimeMode = this.getRuntimeMode();
    if (!secrets.freeSearchMcpUrl) {
      throw new ProviderRequestError('FREE_SEARCH_MCP_URL is not configured.', {
        unavailable: true,
      });
    }
    const validation = validateMcpEndpointUrl(secrets.freeSearchMcpUrl, runtimeMode, true);
    if (!validation.ok) {
      throw new ProviderRequestError(validation.reason || 'Local MCP provider unavailable.', {
        unavailable: true,
      });
    }
    const headers: Record<string, string> = {};
    if (secrets.freeSearchMcpToken) {
      headers.Authorization = `Bearer ${secrets.freeSearchMcpToken}`;
    }
    return { endpointUrl: secrets.freeSearchMcpUrl, headers };
  }

  private pickSearchTool(tools: DiscoveredMcpTool[]): DiscoveredMcpTool | undefined {
    return (
      tools.find((t) => t.name === 'search') ||
      tools.find((t) => t.name.toLowerCase().includes('search')) ||
      tools.find((t) => t.name === 'ask')
    );
  }

  private buildToolArgs(tool: DiscoveredMcpTool, query: SearchQuery): Record<string, unknown> {
    const props = tool.inputSchema?.properties ?? {};
    const args: Record<string, unknown> = {};
    if ('query' in props) args.query = query.query;
    else if ('q' in props) args.q = query.query;
    else if ('question' in props) args.question = query.query;
    else args.query = query.query;

    if ('limit' in props && query.maxResults) args.limit = query.maxResults;
    if ('max_results' in props && query.maxResults) args.max_results = query.maxResults;
    if ('numResults' in props && query.maxResults) args.numResults = query.maxResults;
    return args;
  }

  public async search(query: SearchQuery): Promise<SearchResponse> {
    const conn = this.getConnectionConfig();
    const retrievedAt = new Date().toISOString();
    return withMcpClient(conn, async (client, tools) => {
      const searchTool = this.pickSearchTool(tools);
      if (!searchTool) {
        throw new ProviderRequestError(
          `Connected to free-search-mcp, but no compatible search tool was exposed (found: ${tools.map((t) => t.name).join(', ') || 'none'}).`,
        );
      }
      const res = await client.callTool({
        name: searchTool.name,
        arguments: this.buildToolArgs(searchTool, query),
      });
      const text = extractMcpToolText(res);
      const parsed = parseGenericSearchText(text, this.id, query.query, retrievedAt).slice(
        0,
        query.maxResults ?? 8,
      );
      return {
        providerId: this.id,
        query: query.query,
        results: parsed,
        cached: false,
        retrievedAt,
      };
    });
  }

  public async fetchPage(url: string): Promise<FetchedPage> {
    // Use SSRF-safe direct HTTP fetch or ask/read tool if configured cleanly
    const page = await fetchPublicWebPage(url, this.id);
    if (page.extractionStatus === 'retrieved' || !this.isConfigured()) {
      return page;
    }

    try {
      const conn = this.getConnectionConfig();
      const retrievedAt = new Date().toISOString();
      return await withMcpClient(conn, async (client, tools) => {
        const readTool = tools.find((t) =>
          ['read', 'fetch', 'get_page', 'ask'].some((k) => t.name.toLowerCase().includes(k)),
        );
        if (!readTool) return page;
        const props = readTool.inputSchema?.properties ?? {};
        const args: Record<string, unknown> =
          'url' in props ? { url } : 'urls' in props ? { urls: [url] } : { query: `Read content of ${url}` };
        const res = await client.callTool({ name: readTool.name, arguments: args });
        const text = extractMcpToolText(res);
        if (!text) return page;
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
      return page;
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
            ? 'Local-only MCP server is unavailable in hosted preview mode.'
            : 'Set FREE_SEARCH_MCP_URL in .env to connect local free-search-mcp.',
        checkedAt,
      };
    }

    const start = Date.now();
    try {
      const conn = this.getConnectionConfig();
      return await withMcpClient({ ...conn, timeoutMs: 8000 }, async (_client, tools) => ({
        providerId: this.id,
        status: 'Connected',
        message: `Connected via Streamable HTTP (${tools.length} permitted tools discovered; exec blocked).`,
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

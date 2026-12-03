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
import { extractMcpToolText, withMcpClient } from './mcpHelper.ts';
import { extractDomain, ProviderRequestError, type SearchProvider } from './types.ts';

function parseExaSearchOutput(rawText: string, query: string, retrievedAt: string): SearchResult[] {
  const blocks = rawText.split(/(?=^Title:\s)/m).filter((b) => b.trim().length > 0);
  const results: SearchResult[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    const titleMatch = block.match(/^Title:\s*(.+)$/m);
    const urlMatch = block.match(/^URL:\s*(https?:\/\/\S+)$/m);
    const publishedMatch = block.match(/^Published:\s*(.+)$/m);
    const highlightsIdx = block.indexOf('Highlights:');

    const url = urlMatch?.[1]?.trim() ?? '';
    const canonical = canonicalizeUrl(url);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);

    const publishedRaw = publishedMatch?.[1]?.trim();
    const publishedAt =
      publishedRaw && publishedRaw !== 'N/A' && publishedRaw !== 'Unknown'
        ? publishedRaw
        : undefined;

    const snippet =
      highlightsIdx >= 0
        ? block
            .slice(highlightsIdx + 'Highlights:'.length)
            .replace(/^#+\s*/gm, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 750)
        : block.replace(/\s+/g, ' ').trim().slice(0, 500);

    results.push({
      providerId: 'exa-mcp',
      query,
      title: titleMatch?.[1]?.trim() || extractDomain(canonical),
      url,
      canonicalUrl: canonical,
      domain: extractDomain(canonical),
      snippet,
      publishedAt,
      retrievedAt,
    });
  }

  return results;
}

export class ExaMcpProvider implements SearchProvider {
  public readonly id = 'exa-mcp' as const;
  public readonly name = 'Exa Remote MCP (Hosted Semantic)';
  public readonly type = 'mcp' as const;
  public readonly localOnly = false;
  public enabled = true;

  public isConfigured(): boolean {
    return Boolean(getServerSecrets().exaMcpUrl);
  }

  public getEndpointSummary(): string {
    const secrets = getServerSecrets();
    const keyNote = secrets.exaApiKey ? 'API key enhancement active' : 'Keyless free tier';
    return `${secrets.exaMcpUrl} (${keyNote})`;
  }

  public getSetupInstructions(): string[] {
    return [
      'Exa Remote MCP works out of the box via Streamable HTTP at https://mcp.exa.ai/mcp with keyless anonymous rate limits.',
      'No API key is required for normal zero-cost usage.',
      'Optionally set EXA_API_KEY in .env only if you want higher limits under your own Exa account.',
    ];
  }

  private getConnectionConfig() {
    const secrets = getServerSecrets();
    const headers: Record<string, string> = {};
    if (secrets.exaApiKey) {
      headers['x-api-key'] = secrets.exaApiKey;
    }
    return { endpointUrl: secrets.exaMcpUrl, headers };
  }

  public async search(query: SearchQuery): Promise<SearchResponse> {
    const conn = this.getConnectionConfig();
    const retrievedAt = new Date().toISOString();
    const objective =
      query.objective?.trim() ||
      `Find reliable primary or institutional sources verifying facts about: ${query.query}`;

    return withMcpClient(conn, async (client, tools) => {
      const searchTool = tools.find((t) => t.name === 'web_search_exa') ?? tools[0];
      if (!searchTool) {
        throw new ProviderRequestError('Exa MCP did not expose web_search_exa.');
      }

      const res = await client.callTool({
        name: searchTool.name,
        arguments: {
          query: query.query,
          objective,
          numResults: Math.min(10, Math.max(1, query.maxResults ?? 6)),
        },
      });
      const text = extractMcpToolText(res);
      const parsed = parseExaSearchOutput(text, query.query, retrievedAt);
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
    const retrievedAt = new Date().toISOString();
    let canonicalUrl = url;
    try {
      const safe = await assertSafePublicUrl(url);
      canonicalUrl = safe.canonicalUrl;
      const conn = this.getConnectionConfig();

      return await withMcpClient(conn, async (client, tools) => {
        const fetchTool = tools.find((t) => t.name === 'web_fetch_exa');
        if (!fetchTool) {
          throw new ProviderRequestError('Exa MCP did not expose web_fetch_exa.');
        }

        const res = await client.callTool({
          name: fetchTool.name,
          arguments: {
            urls: [canonicalUrl],
            maxCharacters: 8000,
          },
        });
        const text = extractMcpToolText(res);
        const titleMatch = text.match(/^#\s+(.+)$/m);
        const contentHash = crypto.createHash('sha256').update(text).digest('hex');

        return {
          url,
          canonicalUrl,
          title: titleMatch?.[1]?.trim() || extractDomain(canonicalUrl),
          retrievedText: text.slice(0, 15000),
          retrievedAt,
          httpStatus: text.length > 0 ? 200 : 404,
          contentHash,
          providerUsed: this.id,
          extractionStatus: text.length >= 40 ? 'retrieved' : 'inaccessible',
        };
      });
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
        error: err instanceof Error ? err.message : 'Exa web_fetch_exa failed.',
      };
    }
  }

  public async healthCheck(): Promise<ProviderHealth> {
    const checkedAt = new Date().toISOString();
    const start = Date.now();
    try {
      const conn = this.getConnectionConfig();
      return await withMcpClient({ ...conn, timeoutMs: 10_000 }, async (_client, tools) => ({
        providerId: this.id,
        status: 'Connected',
        message: `Connected to Exa Remote MCP (${tools.map((t) => t.name).join(', ')}).`,
        checkedAt,
        latencyMs: Date.now() - start,
        discoveredTools: tools.map((t) => t.name),
      }));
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
    return searchCacheStore.getProviderUsage(this.id, requestsThisRun);
  }
}

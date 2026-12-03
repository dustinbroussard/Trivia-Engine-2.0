import type {
  FetchedPage,
  ProviderHealth,
  ProviderUsage,
  SearchProviderId,
  SearchQuery,
  SearchResponse,
} from '../../shared/types.ts';

export class ProviderRequestError extends Error {
  public readonly status?: number;
  public readonly isRateLimit: boolean;
  public readonly retryAfterMs?: number;
  public readonly unavailable?: boolean;

  constructor(
    message: string,
    options?: {
      status?: number;
      isRateLimit?: boolean;
      retryAfterMs?: number;
      unavailable?: boolean;
    },
  ) {
    super(message);
    this.name = 'ProviderRequestError';
    this.status = options?.status;
    this.isRateLimit = Boolean(options?.isRateLimit || options?.status === 429);
    this.retryAfterMs = options?.retryAfterMs;
    this.unavailable = options?.unavailable;
  }
}

export function parseRetryAfterMs(headerVal: string | null | undefined): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(300_000, Math.max(1000, Math.round(seconds * 1000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(300_000, delta);
  }
  return undefined;
}

export function extractDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export interface SearchProvider {
  readonly id: SearchProviderId;
  readonly name: string;
  readonly type: 'mcp' | 'rest';
  readonly localOnly: boolean;
  enabled: boolean;

  isConfigured(): boolean;
  getEndpointSummary(): string;
  getSetupInstructions(): string[];

  search(query: SearchQuery): Promise<SearchResponse>;
  fetchPage(url: string): Promise<FetchedPage>;
  healthCheck(): Promise<ProviderHealth>;
  getUsage(requestsThisRun?: number): Promise<ProviderUsage>;
}

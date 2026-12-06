import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, Search } from 'lucide-react';
import type {
  DeduplicatedSource,
  ProviderDashboardItem,
  ProviderStatusLabel,
  SearchCacheStats,
  SearchProviderId,
  SearchResult,
} from '../shared/types';
import {
  clearSearchCache,
  fetchProviders,
  isSafeExternalUrl,
  runLiveSearchTest,
  testProviderConnection,
  toggleProviderEnabled,
} from '../lib/api';

function statusClass(status: ProviderStatusLabel): string {
  switch (status) {
    case 'Connected':
      return 'text-success';
    case 'Rate Limited':
    case 'Cooldown':
      return 'text-warning';
    case 'Error':
      return 'text-danger';
    default:
      return 'text-text-muted';
  }
}

export function SearchProvidersView() {
  const [providers, setProviders] = useState<ProviderDashboardItem[]>([]);
  const [cacheStats, setCacheStats] = useState<SearchCacheStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [testingId, setTestingId] = useState<SearchProviderId | null>(null);
  const [expandedSetup, setExpandedSetup] = useState<SearchProviderId | null>(null);

  // Live Test Search console
  const [testQuery, setTestQuery] = useState('Ada Lovelace Analytical Engine 1843 notes');
  const [testProvider, setTestProvider] = useState<SearchProviderId | 'auto'>('auto');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [multiSources, setMultiSources] = useState<DeduplicatedSource[]>([]);
  const [singleResults, setSingleResults] = useState<SearchResult[]>([]);
  const [searchSummary, setSearchSummary] = useState<string | null>(null);

  async function loadProviders() {
    setLoading(true);
    try {
      const data = await fetchProviders();
      setProviders(data.providers);
      setCacheStats(data.cacheStats);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadProviders();
  }, []);

  async function handleTestConnection(id: SearchProviderId) {
    setTestingId(id);
    try {
      const res = await testProviderConnection(id);
      setProviders(res.providers);
    } finally {
      setTestingId(null);
    }
  }

  async function handleToggle(id: SearchProviderId, enabled: boolean) {
    const res = await toggleProviderEnabled(id, enabled);
    setProviders(res.providers);
  }

  async function handleTestSearch(e: React.FormEvent) {
    e.preventDefault();
    setSearchError(null);
    setMultiSources([]);
    setSingleResults([]);
    setSearchSummary(null);
    setSearching(true);
    try {
      const res = await runLiveSearchTest({
        query: testQuery,
        providerId: testProvider,
        maxResults: 5,
      });
      setCacheStats(res.cacheStats);
      if (res.mode === 'single') {
        setSingleResults(res.results ?? []);
        setSearchSummary(
          `${res.providerId}: ${(res.results ?? []).length} results${res.cached ? ' (cache hit)' : ''}`,
        );
      } else {
        setMultiSources(res.sources ?? []);
        setSearchSummary(
          `Providers used: ${(res.providersUsed ?? []).join(', ') || 'none'} · ${(res.sources ?? []).length} deduplicated sources · ${res.cacheHits ?? 0} cache hits`,
        );
      }
      await loadProviders();
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setSearching(false);
    }
  }

  async function handleClearCache() {
    const stats = await clearSearchCache();
    setCacheStats(stats);
  }

  return (
    <div className="space-y-6">
      {/* Provider Cards */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-base font-semibold text-text-primary">
              Free Search Providers & MCP Adapters
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Priority order executes free local MCP tools first, hosted Exa MCP next, and Tavily free-tier REST only if configured and enabled.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            {cacheStats && (
              <span className="text-text-muted tabular-nums font-mono">
                Cache: {cacheStats.activeSearchEntries} searches · {cacheStats.activePageEntries} pages
              </span>
            )}
            <button
              type="button"
              onClick={handleClearCache}
              className="px-3 py-1.5 rounded-lg border border-border bg-bg-secondary hover:bg-bg-hover text-text-secondary"
            >
              Clear Cache
            </button>
          </div>
        </div>

        {loading && providers.length === 0 ? (
          <div className="rounded-xl border border-border bg-bg-secondary p-8 text-xs text-text-muted">
            Loading search providers...
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {providers.map((p) => (
              <article
                key={p.id}
                className="rounded-xl border border-border bg-bg-secondary p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-mono text-text-muted">
                      Priority #{p.priority} · {p.type.toUpperCase()}
                      {p.localOnly ? ' · Local Only' : ' · Hosted'}
                    </div>
                    <h3 className="text-sm font-semibold text-text-primary mt-0.5">
                      {p.name}
                    </h3>
                    <div className="text-[11px] font-mono text-text-muted truncate mt-0.5">
                      {p.endpointSummary}
                    </div>
                  </div>
                  <div className={`text-xs font-semibold shrink-0 ${statusClass(p.health.status)}`}>
                    {p.health.status}
                  </div>
                </div>

                <p className="text-xs text-text-secondary">{p.health.message}</p>

                <div className="pt-2 border-t border-border-light grid grid-cols-3 gap-2 text-xs tabular-nums">
                  <div>
                    <div className="text-[11px] text-text-muted">Run / Today</div>
                    <div className="font-mono text-text-primary">
                      {p.usage.requestsThisRun} / {p.usage.requestsToday}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-text-muted">Cache Hits</div>
                    <div className="font-mono text-text-primary">{p.usage.cacheHits}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-text-muted">Free Quota</div>
                    <div className="font-mono text-text-primary">
                      {p.usage.remainingFreeCredits !== undefined
                        ? `${p.usage.remainingFreeCredits}/${p.usage.monthlyBudget}`
                        : 'Zero-Cost'}
                    </div>
                  </div>
                </div>

                {p.health.discoveredTools && p.health.discoveredTools.length > 0 && (
                  <div className="text-[11px] font-mono text-text-muted">
                    MCP tools exposed: {p.health.discoveredTools.join(', ')}
                  </div>
                )}

                <div className="pt-2 border-t border-border-light flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={testingId === p.id}
                      onClick={() => handleTestConnection(p.id)}
                      className="px-3 py-1.5 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs text-text-primary inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${testingId === p.id ? 'animate-spin' : ''}`} />
                      Test Connection
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggle(p.id, !p.enabled)}
                      className={`px-3 py-1.5 rounded-lg border text-xs ${
                        p.enabled
                          ? 'border-border-light text-text-secondary hover:bg-bg-hover'
                          : 'border-warning/40 text-warning hover:bg-bg-hover'
                      }`}
                    >
                      {p.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedSetup((prev) => (prev === p.id ? null : p.id))
                    }
                    className="text-xs text-info hover:underline"
                  >
                    {expandedSetup === p.id ? 'Hide Setup' : 'Local Linux Setup'}
                  </button>
                </div>

                {expandedSetup === p.id && (
                  <ul className="pt-2 border-t border-border-light space-y-1 text-[11px] text-text-muted list-disc pl-4">
                    {p.setupInstructions.map((line, idx) => (
                      <li key={idx} className="font-mono break-all">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Live Search Test Console */}
      <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">
            Test Search Query (Live + SQLite Cache Check)
          </h3>
          <p className="text-xs text-text-muted mt-0.5">
            Verify live provider responses, rate-limit handling, and URL canonicalization/deduplication.
          </p>
        </div>

        <form onSubmit={handleTestSearch} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            aria-label="Search query to test providers"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            placeholder="Enter factual search query..."
            className="flex-1 h-10 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary"
          />
          <select
            value={testProvider}
            onChange={(e) => setTestProvider(e.target.value as SearchProviderId | 'auto')}
            aria-label="Provider for test search"
            className="h-10 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary"
          >
            <option value="auto">Auto Multi-Provider (Stage 2 mode)</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={searching}
            className="h-10 px-4 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5" />
            {searching ? 'Searching...' : 'Test Search'}
          </button>
        </form>

        {searchError && <p className="text-xs text-danger">{searchError}</p>}
        {searchSummary && <p className="text-xs text-success font-mono">{searchSummary}</p>}

        {(multiSources.length > 0 || singleResults.length > 0) && (
          <div className="divide-y divide-border-light border border-border-light rounded-lg bg-bg-primary">
            {multiSources.map((s) => (
              <div key={s.canonicalUrl} className="p-3.5 space-y-1 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium text-text-primary">{s.title}</span>
                  <span className="font-mono text-[11px] text-info shrink-0">
                    {s.providers.join(' + ')} ({s.independentGroupCount} group)
                  </span>
                </div>
                <p className="text-text-secondary line-clamp-2">{s.snippet}</p>
                {isSafeExternalUrl(s.url) && (
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-info hover:underline inline-flex items-center gap-1 font-mono text-[11px]"
                  >
                    {s.url} <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            ))}

            {singleResults.map((r, i) => (
              <div key={`${r.canonicalUrl}-${i}`} className="p-3.5 space-y-1 text-xs">
                <div className="font-medium text-text-primary">{r.title}</div>
                <p className="text-text-secondary line-clamp-2">{r.snippet}</p>
                {isSafeExternalUrl(r.url) && (
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-info hover:underline inline-flex items-center gap-1 font-mono text-[11px]"
                  >
                    {r.url} <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

import { ArrowRight, Database, Layers, Search, ShieldCheck } from 'lucide-react';
import {
  OFFICIAL_CATEGORIES,
  type DashboardOverview,
  type ProviderStatusLabel,
} from '../shared/types';

export type AdminSection =
  | 'dashboard'
  | 'pipeline'
  | 'review'
  | 'bank'
  | 'ledger'
  | 'providers'
  | 'models'
  | 'prompts'
  | 'history'
  | 'settings';

interface DashboardViewProps {
  overview: DashboardOverview | null;
  onNavigate: (section: AdminSection) => void;
}

function statusColorClass(status: ProviderStatusLabel): string {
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

export function DashboardView({ overview, onNavigate }: DashboardViewProps) {
  if (!overview) {
    return (
      <div className="rounded-xl border border-border bg-bg-secondary p-8 text-sm text-text-muted">
        Loading Trivia Engine 2.0 operational telemetry...
      </div>
    );
  }

  const kpis = [
    { label: 'Discoveries', value: overview.totals.discoveries },
    { label: 'Stage 2 Accepted', value: overview.totals.acceptedDiscoveries },
    { label: 'Drafts Created', value: overview.totals.draftQuestions },
    { label: 'Editorial Passed', value: overview.totals.editedQuestions },
    { label: 'Styled', value: overview.totals.styledQuestions },
    { label: 'Approved Bank', value: overview.questionCount },
    { label: 'Ledger Facts', value: overview.ledgerCount },
  ];

  const activeRun = overview.activeRun;

  return (
    <div className="space-y-6">
      {/* Funnel & Ledger Totals */}
      <section className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        {kpis.map((item) => (
          <div
            key={item.label}
            className="rounded-xl border border-border bg-bg-secondary p-4 flex flex-col justify-between"
          >
            <span className="text-xs text-text-muted">{item.label}</span>
            <span className="text-2xl font-semibold text-text-primary tabular-nums mt-2">
              {item.value}
            </span>
          </div>
        ))}
      </section>

      {/* Active Run & Quick Launch */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl border border-border bg-bg-secondary p-6 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h2 className="text-base font-semibold text-text-primary">
                Pipeline & Active Run Status
              </h2>
              <p className="text-xs text-text-muted mt-1">
                {overview.runCount} total runs recorded · Runtime:{' '}
                <span className="font-mono text-text-secondary">
                  {overview.settings.runtime_mode}
                </span>{' '}
                · Zero-cost guard:{' '}
                <span className={overview.settings.free_models_only ? 'text-success' : 'text-warning'}>
                  {overview.settings.free_models_only ? 'Strict Free Only' : 'Paid Allowed'}
                </span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('pipeline')}
              className="px-3.5 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 whitespace-nowrap"
            >
              <Layers className="w-3.5 h-3.5" />
              Open Pipeline Controls
            </button>
          </div>

          {activeRun ? (
            <div className="pt-4 border-t border-border-light space-y-3">
              <div className="flex items-center justify-between gap-3 flex-wrap text-xs">
                <div className="font-mono text-text-primary">
                  {activeRun.run_id}{' '}
                  <span className="text-text-muted">
                    · {activeRun.config.target_category} · {activeRun.status.toUpperCase()}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('review')}
                  className="text-info hover:underline inline-flex items-center gap-1"
                >
                  Inspect in Review Queue
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
              <div className="grid grid-cols-6 gap-2">
                {([1, 2, 3, 4, 5, 6] as const).map((s) => {
                  const st = activeRun.stage_status[s];
                  const color =
                    st === 'completed'
                      ? 'text-success border-success/40'
                      : st === 'running'
                        ? 'text-info border-info/50'
                        : st === 'failed'
                          ? 'text-danger border-danger/40'
                          : 'text-text-muted border-border-light';
                  return (
                    <div
                      key={s}
                      className={`rounded-lg border px-2.5 py-2 text-center bg-bg-primary ${color}`}
                    >
                      <div className="text-[11px] font-mono">S{s}</div>
                      <div className="text-[11px] capitalize mt-0.5 truncate">{st}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="pt-4 border-t border-border-light text-xs text-text-muted">
              No pipeline batches executed yet. Configure OpenRouter and start a batch in Pipeline Controls.
            </div>
          )}
        </div>

        {/* Storage & Cache Health */}
        <div className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-text-primary flex items-center gap-2">
              <Database className="w-4 h-4 text-text-muted" />
              Storage & Cache
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-xs text-info hover:underline"
            >
              Configure
            </button>
          </div>

          <div className="space-y-2.5 text-xs divide-y divide-border-light">
            <div className="flex items-center justify-between pt-1">
              <span className="text-text-muted">Active Storage</span>
              <span className="font-mono text-text-primary uppercase">
                {overview.storage.activeBackend === 'supabase' ? 'Supabase' : 'SQLite Local'}
              </span>
            </div>
            <div className="flex items-center justify-between pt-2.5">
              <span className="text-text-muted">Supabase Ready</span>
              <span className={overview.storage.supabaseReady ? 'text-success' : 'text-text-muted'}>
                {overview.storage.supabaseReady
                  ? 'Connected'
                  : overview.storage.supabaseConfigured
                    ? 'Missing Schema'
                    : 'Not Configured'}
              </span>
            </div>
            <div className="flex items-center justify-between pt-2.5">
              <span className="text-text-muted">Cached Searches</span>
              <span className="font-mono tabular-nums text-text-primary">
                {overview.cacheStats.activeSearchEntries} active / {overview.cacheStats.searchEntries} total
              </span>
            </div>
            <div className="flex items-center justify-between pt-2.5">
              <span className="text-text-muted">Cached Pages</span>
              <span className="font-mono tabular-nums text-text-primary">
                {overview.cacheStats.activePageEntries} active ({Math.round(overview.cacheStats.totalSizeBytes / 1024)} KB)
              </span>
            </div>
          </div>

          {overview.storage.supabaseNote && !overview.storage.supabaseReady && (
            <p className="text-[11px] text-text-muted pt-1 leading-relaxed">
              {overview.storage.supabaseNote}
            </p>
          )}
        </div>
      </section>

      {/* Search Providers Summary + Category Breakdown + Stage Models */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-text-primary flex items-center gap-2">
              <Search className="w-4 h-4 text-text-muted" />
              Search Providers
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('providers')}
              className="text-xs text-info hover:underline"
            >
              Manage
            </button>
          </div>

          <div className="divide-y divide-border-light text-xs">
            {overview.providers.map((p) => (
              <div key={p.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-medium text-text-primary truncate">{p.name}</div>
                  <div className="text-[11px] text-text-muted truncate">
                    {p.usage.requestsToday} today · {p.usage.cacheHits} cache hits
                  </div>
                </div>
                <span className={`font-medium shrink-0 ${statusColorClass(p.health.status)}`}>
                  {p.health.status}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-text-primary flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-text-muted" />
              Official Categories
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('bank')}
              className="text-xs text-info hover:underline"
            >
              View Bank
            </button>
          </div>

          <div className="divide-y divide-border-light text-xs">
            {OFFICIAL_CATEGORIES.map((cat) => (
              <div key={cat} className="py-2.5 flex items-center justify-between">
                <span className="text-text-secondary">{cat}</span>
                <span className="font-mono tabular-nums text-text-primary">
                  {overview.categoryCounts[cat] ?? 0}
                </span>
              </div>
            ))}
          </div>
          <div className="pt-2 text-[11px] text-text-muted tabular-nums">
            Difficulty split: easy {overview.difficultyCounts.easy} · medium{' '}
            {overview.difficultyCounts.medium} · hard {overview.difficultyCounts.hard}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-text-primary">Stage Models</h2>
            <button
              type="button"
              onClick={() => onNavigate('models')}
              className="text-xs text-info hover:underline"
            >
              Configure
            </button>
          </div>
          <div className="divide-y divide-border-light text-xs">
            {([1, 2, 3, 4, 5, 6] as const).map((s) => (
              <div key={s} className="py-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-text-muted shrink-0">Stage {s}</span>
                  <span className="font-mono text-text-primary truncate">
                    {overview.stageModelTelemetry[s]?.models.join(', ') || overview.settings.stage_models[s]}
                  </span>
                </div>
                {activeRun && (
                  <div className="text-[10px] text-text-muted leading-relaxed">
                    {(() => {
                      const activity = activeRun.stage_activity?.[s];
                      const model = overview.stageModelTelemetry[s];
                      return `${activity?.elapsed_ms ?? 0} ms total · ${model?.requests ?? activity?.model_calls ?? 0} model requests · ${model?.average_latency_ms ?? 0} ms avg · ${activity?.searches_executed ?? 0} searches · ${activity?.pages_fetched ?? 0} pages · ${activity?.cache_hits ?? 0} cache hits · ${model?.errors ?? 0} errors · ${model?.retries ?? 0} retries · ${(model?.interaction_methods ?? []).join(', ') || 'no requests'} · providers ${(activity?.providers_used ?? []).join(', ') || 'none'}`;
                    })()}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

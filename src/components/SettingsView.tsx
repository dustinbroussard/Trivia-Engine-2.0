import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Database, HardDrive, Save } from 'lucide-react';
import type {
  ActiveStorageInfo,
  DashboardOverview,
  EngineSettings,
  RuntimeMode,
  SearchProviderId,
  StorageBackendMode,
} from '../shared/types';
import {
  clearSearchCache,
  createSqliteBackup,
  fetchSettings,
  saveSettings,
} from '../lib/api';

interface SettingsViewProps {
  onSettingsUpdated: (next: EngineSettings) => void;
  onRefreshOverview: () => void;
}

export function SettingsView({
  onSettingsUpdated,
  onRefreshOverview,
}: SettingsViewProps) {
  const [settings, setSettings] = useState<EngineSettings | null>(null);
  const [storage, setStorage] = useState<ActiveStorageInfo | null>(null);
  const [secrets, setSecrets] = useState<DashboardOverview['secretsConfigured'] | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetchSettings()
      .then((res) => {
        setSettings(res.settings);
        setStorage(res.storage);
        setSecrets(res.secretsConfigured);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load settings.');
      });
  }, []);

  if (!settings) {
    return (
      <div className="rounded-xl border border-border bg-bg-secondary p-8 text-xs text-text-muted">
        Loading engine settings...
      </div>
    );
  }

  function movePriority(index: number, delta: -1 | 1) {
    if (!settings) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= settings.provider_priority.length) return;
    const copy = [...settings.provider_priority];
    [copy[index], copy[nextIdx]] = [copy[nextIdx], copy[index]];
    setSettings({ ...settings, provider_priority: copy });
  }

  async function handleSave() {
    if (!settings) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await saveSettings(settings);
      setSettings(res.settings);
      setStorage(res.storage);
      onSettingsUpdated(res.settings);
      onRefreshOverview();
      setMessage('Settings persisted cleanly.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handleBackup() {
    setMessage(null);
    try {
      const backupPath = await createSqliteBackup();
      setMessage(`SQLite backup written to ${backupPath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup failed.');
    }
  }

  async function handleClearCache() {
    await clearSearchCache();
    onRefreshOverview();
    setMessage('SQLite search and page caches cleared.');
  }

  const PROVIDER_LABELS: Record<SearchProviderId, string> = {
    'free-search-mcp': 'Local Free Search MCP',
    'searxng-mcp': 'Local SearXNG MCP',
    'exa-mcp': 'Hosted Exa MCP',
    tavily: 'Tavily Free-Tier REST',
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-base font-semibold text-text-primary">
              Runtime, Storage & Search Policy
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Switch between AI Studio preview mode and local Linux/Pop!_OS runtime mode, adjust cache TTLs, and control storage backends.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-4 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <div className="space-y-1.5">
            <label htmlFor="runtime-mode" className="text-text-secondary block font-medium">
              Runtime Mode
            </label>
            <select
              id="runtime-mode"
              value={settings.runtime_mode}
              onChange={(e) =>
                setSettings({ ...settings, runtime_mode: e.target.value as RuntimeMode })
              }
              className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-text-primary"
            >
              <option value="preview">preview (Hosted AI Studio — skips loopback MCP)</option>
              <option value="local">local (Linux / Pop!_OS — enables loopback MCP)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="storage-backend" className="text-text-secondary block font-medium">
              Storage Backend Preference
            </label>
            <select
              id="storage-backend"
              value={settings.storage_backend}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  storage_backend: e.target.value as StorageBackendMode,
                })
              }
              className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-text-primary"
            >
              <option value="auto">auto (Supabase when ready, SQLite fallback)</option>
              <option value="sqlite">sqlite (Local-only SQLite)</option>
              <option value="supabase">supabase (Require Supabase when ready)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="tavily-budget" className="text-text-secondary block font-medium">
              Tavily Monthly Credit Cap
            </label>
            <input
              id="tavily-budget"
              type="number"
              min={1}
              max={100000}
              value={settings.tavily_monthly_budget}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  tavily_monthly_budget: Math.max(1, Number(e.target.value) || 1000),
                })
              }
              className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-text-primary tabular-nums"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="search-ttl" className="text-text-secondary block font-medium">
              Search Cache TTL (Minutes)
            </label>
            <input
              id="search-ttl"
              type="number"
              min={1}
              max={10080}
              value={settings.search_cache_ttl_minutes}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  search_cache_ttl_minutes: Math.max(1, Number(e.target.value) || 60),
                })
              }
              className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-text-primary tabular-nums"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="page-ttl" className="text-text-secondary block font-medium">
              Page Fetch Cache TTL (Hours)
            </label>
            <input
              id="page-ttl"
              type="number"
              min={1}
              max={720}
              value={settings.page_cache_ttl_hours}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  page_cache_ttl_hours: Math.max(1, Number(e.target.value) || 24),
                })
              }
              className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-text-primary tabular-nums"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="search-retries" className="text-text-secondary block font-medium">
              Max Search Retries
            </label>
            <input
              id="search-retries"
              type="number"
              min={0}
              max={5}
              value={settings.max_search_retries}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  max_search_retries: Math.min(5, Math.max(0, Number(e.target.value) || 0)),
                })
              }
              className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-text-primary tabular-nums"
            />
          </div>
        </div>

        {message && <p className="text-xs text-success">{message}</p>}
        {error && <p className="text-xs text-danger">{error}</p>}
      </section>

      {/* Search Provider Priority & Database Tools */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
          <h3 className="text-sm font-semibold text-text-primary">
            Search Provider Failover Order
          </h3>
          <div className="divide-y divide-border-light text-xs">
            {settings.provider_priority.map((pid, idx) => (
              <div key={pid} className="py-2.5 flex items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-text-muted mr-2">#{idx + 1}</span>
                  <span className="text-text-primary font-medium">{PROVIDER_LABELS[pid]}</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => movePriority(idx, -1)}
                    aria-label={`Move ${pid} up`}
                    className="p-1.5 rounded border border-border-light hover:bg-bg-hover disabled:opacity-30"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === settings.provider_priority.length - 1}
                    onClick={() => movePriority(idx, 1)}
                    aria-label={`Move ${pid} down`}
                    className="p-1.5 rounded border border-border-light hover:bg-bg-hover disabled:opacity-30"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
          <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
            <Database className="w-4 h-4 text-text-muted" />
            Database Paths, Backups & Env Status
          </h3>

          {storage && (
            <div className="space-y-1.5 text-xs font-mono text-text-muted">
              <div>Active backend: {storage.activeBackend}</div>
              <div>Engine SQLite: {storage.sqlitePath}</div>
              <div>Cache SQLite: {storage.searchCacheSqlitePath}</div>
              {storage.supabaseNote && <div className="text-warning">{storage.supabaseNote}</div>}
            </div>
          )}

          <div className="flex items-center gap-2 flex-wrap pt-2">
            <button
              type="button"
              onClick={handleBackup}
              className="px-3.5 py-2 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs text-text-primary inline-flex items-center gap-1.5"
            >
              <HardDrive className="w-3.5 h-3.5" />
              Create SQLite Backup
            </button>
            <button
              type="button"
              onClick={handleClearCache}
              className="px-3.5 py-2 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs text-text-secondary"
            >
              Clear Search Cache
            </button>
          </div>

          {secrets && (
            <div className="pt-3 border-t border-border-light grid grid-cols-2 gap-1.5 text-[11px] font-mono">
              {Object.entries(secrets).map(([k, present]) => (
                <div key={k} className="flex items-center justify-between gap-2">
                  <span className="text-text-muted truncate">{k}</span>
                  <span className={present ? 'text-success' : 'text-text-muted'}>
                    {present ? 'set' : 'unset'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

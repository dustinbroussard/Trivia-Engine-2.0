import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Cpu,
  Database,
  FileText,
  History,
  Layers,
  ListChecks,
  Menu,
  Moon,
  Search,
  Settings as SettingsIcon,
  Sun,
  X,
} from 'lucide-react';
import type {
  DashboardOverview,
  EngineSettings,
  OpenRouterModelInfo,
  PipelineRun,
  SchedulerState,
} from './shared/types';
import {
  fetchOpenRouterModels,
  fetchOverview,
  fetchRunById,
  fetchRuns,
  fetchScheduler,
} from './lib/api';
import { DashboardView, type AdminSection } from './components/DashboardView';
import { PipelineStudio } from './components/PipelineStudio';
import { ReviewQueue } from './components/ReviewQueue';
import { QuestionBank } from './components/QuestionBank';
import { FactLedger } from './components/FactLedger';
import { SearchProvidersView } from './components/SearchProvidersView';
import { ModelSettingsView } from './components/ModelSettingsView';
import { PromptManagerView } from './components/PromptManagerView';
import { RunHistoryView } from './components/RunHistoryView';
import { SettingsView } from './components/SettingsView';

type ThemeMode = 'default-dark' | 'default-light';

const SECTION_TITLES: Record<AdminSection, string> = {
  dashboard: 'Dashboard',
  pipeline: 'Pipeline',
  review: 'Review Queue',
  bank: 'Question Bank',
  ledger: 'Fact Ledger',
  providers: 'Search Providers',
  models: 'Model Settings',
  prompts: 'Prompt Manager',
  history: 'Run History',
  settings: 'Settings',
};

export default function App() {
  const [section, setSection] = useState<AdminSection>('dashboard');
  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('trivia_engine_theme');
      if (saved === 'default-light' || saved === 'default-dark') return saved;
    }
    return 'default-dark';
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [activeRun, setActiveRun] = useState<PipelineRun | null>(null);
  const [settings, setSettings] = useState<EngineSettings | null>(null);
  const [models, setModels] = useState<OpenRouterModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [scheduler, setScheduler] = useState<SchedulerState | null>(null);
  const [countdownSeconds, setCountdownSeconds] = useState<number | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    root.setAttribute('data-theme', theme);
    if (theme === 'default-dark') {
      root.classList.add('dark');
      root.classList.remove('light');
      body.classList.add('dark');
      body.classList.remove('light');
    } else {
      root.classList.add('light');
      root.classList.remove('dark');
      body.classList.add('light');
      body.classList.remove('dark');
    }
    window.localStorage.setItem('trivia_engine_theme', theme);
  }, [theme]);

  const loadModels = useCallback(async (refresh = false) => {
    setModelsLoading(true);
    setModelsError(null);
    try {
      const list = await fetchOpenRouterModels(refresh);
      setModels(list);
    } catch (err) {
      setModelsError(
        err instanceof Error ? err.message : 'Unable to fetch OpenRouter catalog.',
      );
    } finally {
      setModelsLoading(false);
    }
  }, []);

  const loadOverviewAndRuns = useCallback(async () => {
    try {
      const [ov, runList, sched] = await Promise.all([
        fetchOverview(),
        fetchRuns(),
        fetchScheduler(),
      ]);
      setOverview(ov);
      setSettings(ov.settings);
      setRuns(runList);
      setScheduler(sched);
      setActiveRun((prev) => {
        if (prev) {
          return runList.find((r) => r.run_id === prev.run_id) ?? runList[0] ?? null;
        }
        return runList[0] ?? null;
      });
    } catch {
      // Handled gracefully
    }
  }, []);

  useEffect(() => {
    void loadOverviewAndRuns();
    void loadModels(false);
  }, [loadOverviewAndRuns, loadModels]);

  // Listen to live server-side scheduler stream
  useEffect(() => {
    const es = new EventSource('/api/scheduler/stream');
    es.onmessage = (event) => {
      try {
        const nextSched = JSON.parse(event.data) as SchedulerState;
        setScheduler(nextSched);
        if (nextSched.last_run_id) {
          setActiveRun((prev) => {
            if (prev?.run_id === nextSched.last_run_id) return prev;
            void fetchRunById(nextSched.last_run_id!)
              .then((fetchedRun) => {
                handleSelectRun(fetchedRun);
              })
              .catch(() => undefined);
            return prev;
          });
        }
      } catch {
        // Ignore heartbeat
      }
    };
    return () => es.close();
  }, []);

  useEffect(() => {
    if (!scheduler?.enabled || !scheduler.next_run_at) {
      setCountdownSeconds(null);
      return;
    }
    const targetMs = new Date(scheduler.next_run_at).getTime();
    const tick = () => {
      setCountdownSeconds(Math.max(0, Math.ceil((targetMs - Date.now()) / 1000)));
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [scheduler?.enabled, scheduler?.next_run_at]);

  function handleRunUpdated(updated: PipelineRun) {
    setActiveRun(updated);
    setRuns((prev) => {
      const idx = prev.findIndex((r) => r.run_id === updated.run_id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = updated;
        return next;
      }
      return [updated, ...prev];
    });
  }

  function handleSelectRun(selected: PipelineRun) {
    setActiveRun(selected);
    setRuns((prev) => {
      if (prev.some((r) => r.run_id === selected.run_id)) return prev;
      return [selected, ...prev];
    });
  }

  const navItems: Array<{
    id: AdminSection;
    label: string;
    icon: typeof Activity;
    count?: number;
  }> = [
    { id: 'dashboard', label: 'Dashboard', icon: Activity },
    { id: 'pipeline', label: 'Pipeline', icon: Layers },
    { id: 'review', label: 'Review Queue', icon: ListChecks },
    { id: 'bank', label: 'Question Bank', icon: BookOpen, count: overview?.questionCount },
    { id: 'ledger', label: 'Fact Ledger', icon: Database, count: overview?.ledgerCount },
    { id: 'providers', label: 'Search Providers', icon: Search },
    { id: 'models', label: 'Model Settings', icon: Cpu },
    { id: 'prompts', label: 'Prompt Manager', icon: FileText },
    { id: 'history', label: 'Run History', icon: History, count: overview?.runCount },
    { id: 'settings', label: 'Settings', icon: SettingsIcon },
  ];

  const sidebarContent = (
    <div className="flex flex-col h-full justify-between p-4">
      <div className="space-y-5 overflow-y-auto pr-1">
        <div className="px-2 pt-1">
          <span className="text-base font-bold tracking-tight text-text-primary whitespace-nowrap">
            Trivia Engine 2.0
          </span>
          <p className="text-[11px] text-text-muted mt-0.5">
            6-Stage OpenRouter + MCP System
          </p>
        </div>

        <nav className="space-y-0.5" aria-label="Primary Navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 whitespace-nowrap ${
                  active
                    ? 'bg-bg-tertiary text-text-primary font-semibold'
                    : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {typeof item.count === 'number' && (
                  <span className="text-[11px] font-mono tabular-nums text-text-muted">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="pt-4 border-t border-border-light space-y-2">
        <button
          type="button"
          onClick={() =>
            setTheme((t) => (t === 'default-dark' ? 'default-light' : 'default-dark'))
          }
          className="w-full px-3 py-2 rounded-lg border border-border-light bg-bg-primary hover:bg-bg-hover text-xs font-medium text-text-secondary flex items-center justify-between whitespace-nowrap"
        >
          <span>{theme === 'default-dark' ? 'AMOLED Dark' : 'Clean Light'}</span>
          {theme === 'default-dark' ? (
            <Sun className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          )}
        </button>
      </div>
    </div>
  );

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-bg-primary text-text-primary">
      <aside className="hidden md:block w-60 shrink-0 border-r border-border bg-bg-secondary">
        {sidebarContent}
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="w-60 bg-bg-secondary border-r border-border h-full">
            <div className="flex justify-end p-2">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-2 text-text-muted hover:text-text-primary"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {sidebarContent}
          </div>
          <div
            className="flex-1 bg-black/60"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* 3-Zone Top Bar */}
        <header className="h-14 shrink-0 px-6 border-b border-border bg-bg-primary flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="md:hidden p-2 -ml-2 rounded-lg text-text-secondary hover:bg-bg-hover"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-text-muted hidden sm:inline whitespace-nowrap">
                Trivia Engine 2.0
              </span>
              <span className="text-text-muted hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-text-primary whitespace-nowrap">
                {SECTION_TITLES[section]}
              </h1>
            </div>
          </div>

          <div className="hidden lg:flex items-center gap-3 text-xs text-text-muted tabular-nums whitespace-nowrap">
            <span>
              Storage:{' '}
              <span className="font-mono text-text-secondary">
                {overview?.storage.activeBackend === 'supabase' ? 'Supabase' : 'SQLite'}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>{overview?.questionCount ?? 0} Approved</span>
            <span aria-hidden="true">·</span>
            <span>{overview?.ledgerCount ?? 0} Ledger Facts</span>
            {scheduler?.enabled && countdownSeconds !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-info font-mono">
                  Next batch {Math.floor(countdownSeconds / 60)}:
                  {String(countdownSeconds % 60).padStart(2, '0')}
                </span>
              </>
            )}
          </div>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setSection(section === 'pipeline' ? 'bank' : 'pipeline')}
              className="px-3.5 py-1.5 rounded-lg bg-accent-primary text-bg-primary hover:opacity-90 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              {section === 'pipeline' ? 'Question Bank' : 'Pipeline Controls'}
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6 lg:p-8">
          <div className="max-w-6xl mx-auto">
            {section === 'dashboard' && (
              <DashboardView overview={overview} onNavigate={setSection} />
            )}
            {section === 'pipeline' && (
              <PipelineStudio
                runs={runs}
                activeRun={activeRun}
                settings={settings}
                models={models}
                modelsLoading={modelsLoading}
                modelsError={modelsError}
                scheduler={scheduler}
                countdownSeconds={countdownSeconds}
                onRefreshModels={() => void loadModels(true)}
                onSelectRun={handleSelectRun}
                onRunUpdated={handleRunUpdated}
                onSchedulerUpdated={setScheduler}
                onRefreshOverview={loadOverviewAndRuns}
                onInspectReviewQueue={() => setSection('review')}
              />
            )}
            {section === 'review' && (
              <ReviewQueue
                run={activeRun}
                runs={runs}
                onSelectRun={handleSelectRun}
              />
            )}
            {section === 'bank' && (
              <QuestionBank
                onGoToPipeline={() => setSection('pipeline')}
                onRefreshOverview={loadOverviewAndRuns}
              />
            )}
            {section === 'ledger' && (
              <FactLedger onGoToPipeline={() => setSection('pipeline')} />
            )}
            {section === 'providers' && <SearchProvidersView />}
            {section === 'models' && (
              <ModelSettingsView
                settings={settings}
                models={models}
                modelsLoading={modelsLoading}
                modelsError={modelsError}
                onRefreshModels={() => void loadModels(true)}
                onSettingsUpdated={(next) => {
                  setSettings(next);
                  void loadOverviewAndRuns();
                }}
              />
            )}
            {section === 'prompts' && <PromptManagerView />}
            {section === 'history' && (
              <RunHistoryView
                runs={runs}
                onInspectRun={(run) => {
                  handleSelectRun(run);
                  setSection('review');
                }}
              />
            )}
            {section === 'settings' && (
              <SettingsView
                onSettingsUpdated={(next) => setSettings(next)}
                onRefreshOverview={loadOverviewAndRuns}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

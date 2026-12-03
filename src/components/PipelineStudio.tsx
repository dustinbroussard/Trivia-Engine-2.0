import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Pause,
  Play,
  RotateCcw,
  Square,
  StepForward,
} from 'lucide-react';
import {
  OFFICIAL_CATEGORIES,
  type EngineSettings,
  type ExecutionMode,
  type OpenRouterModelInfo,
  type PipelineRun,
  type PlayCategory,
  type SchedulerState,
  type StageNumber,
} from '../shared/types';
import {
  cancelRun,
  pauseRun,
  resumeRun,
  runSingleStage,
  startRun,
  stepRun,
  updateScheduler,
} from '../lib/api';
import { ModelSelector } from './ModelSelector';

interface PipelineStudioProps {
  runs: PipelineRun[];
  activeRun: PipelineRun | null;
  settings: EngineSettings | null;
  models: OpenRouterModelInfo[];
  modelsLoading: boolean;
  modelsError: string | null;
  scheduler: SchedulerState | null;
  countdownSeconds: number | null;
  onRefreshModels: () => void;
  onSelectRun: (run: PipelineRun) => void;
  onRunUpdated: (run: PipelineRun) => void;
  onSchedulerUpdated: (sched: SchedulerState) => void;
  onRefreshOverview: () => void;
  onInspectReviewQueue: () => void;
}

const STAGE_LABELS: Record<StageNumber, string> = {
  1: 'Discovery Researcher',
  2: 'Independent Verifier',
  3: 'Question Writer',
  4: 'Adversarial Editor',
  5: 'Styling & Humor',
  6: 'Final Audit & Ledger',
};

function formatCountdown(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function PipelineStudio({
  runs,
  activeRun,
  settings,
  models,
  modelsLoading,
  modelsError,
  scheduler,
  countdownSeconds,
  onRefreshModels,
  onSelectRun,
  onRunUpdated,
  onSchedulerUpdated,
  onRefreshOverview,
  onInspectReviewQueue,
}: PipelineStudioProps) {
  const [defaultModel, setDefaultModel] = useState(
    settings?.default_model || 'openrouter/free',
  );
  const [category, setCategory] = useState<PlayCategory>('Random');
  const [batchSize, setBatchSize] = useState<number>(settings?.default_batch_size ?? 10);
  const [maxRetries, setMaxRetries] = useState<number>(
    settings?.default_editorial_retries ?? 2,
  );
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('full');

  const [timerMinutes, setTimerMinutes] = useState(10);
  const [maxBatches, setMaxBatches] = useState(0);
  const [savingTimer, setSavingTimer] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (settings) {
      setDefaultModel(settings.default_model);
      setBatchSize(settings.default_batch_size);
      setMaxRetries(settings.default_editorial_retries);
    }
  }, [settings]);

  useEffect(() => {
    if (scheduler) {
      setTimerMinutes(scheduler.interval_minutes);
      setMaxBatches(scheduler.max_batches);
    }
  }, [scheduler]);

  // Subscribe to SSE stream for currently running run
  useEffect(() => {
    if (!activeRun || activeRun.status !== 'running') return;
    const es = new EventSource(`/api/runs/${encodeURIComponent(activeRun.run_id)}/stream`);
    es.onmessage = (event) => {
      try {
        const updated = JSON.parse(event.data) as PipelineRun;
        onRunUpdated(updated);
        if (updated.status === 'completed') {
          onRefreshOverview();
        }
      } catch {
        // Ignore heartbeat
      }
    };
    return () => es.close();
  }, [activeRun?.run_id, activeRun?.status]);

  const isRunning = activeRun?.status === 'running';
  const isPaused = activeRun?.status === 'paused';
  const freeOnlyLocked = settings ? settings.free_models_only || !settings.allow_paid_models : true;

  async function handleStartRun() {
    setActionError(null);
    setSubmitting(true);
    try {
      const created = await startRun({
        default_model: defaultModel,
        stage_models:
          settings && defaultModel === settings.default_model
            ? settings.stage_models
            : undefined,
        target_category: category,
        batch_size: batchSize,
        max_retries: maxRetries,
        execution_mode: executionMode,
      });
      onRunUpdated(created);
      onRefreshOverview();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to start pipeline run.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePause() {
    if (!activeRun) return;
    setActionError(null);
    try {
      const updated = await pauseRun(activeRun.run_id);
      onRunUpdated(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to pause run.');
    }
  }

  async function handleResume() {
    if (!activeRun) return;
    setActionError(null);
    try {
      const updated = await resumeRun(activeRun.run_id);
      onRunUpdated(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to resume run.');
    }
  }

  async function handleStep() {
    if (!activeRun) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const updated = await stepRun(activeRun.run_id);
      onRunUpdated(updated);
      if (updated.status === 'completed') onRefreshOverview();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to execute next stage.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSingleStage(stage: StageNumber) {
    if (!activeRun) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const updated = await runSingleStage(activeRun.run_id, stage);
      onRunUpdated(updated);
      if (stage === 6) onRefreshOverview();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Stage ${stage} failed.`);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStop() {
    if (!activeRun) return;
    setActionError(null);
    try {
      await cancelRun(activeRun.run_id);
      onRunUpdated({ ...activeRun, status: 'cancelled' });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to stop run.');
    }
  }

  async function handleToggleTimer(enable: boolean) {
    setSavingTimer(true);
    setActionError(null);
    try {
      const next = await updateScheduler({
        enabled: enable,
        interval_minutes: timerMinutes,
        max_batches: maxBatches,
        model: defaultModel,
        target_category: category,
        batch_size: batchSize,
        max_retries: maxRetries,
      });
      onSchedulerUpdated(next);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update batch timer.');
    } finally {
      setSavingTimer(false);
    }
  }

  async function handleResetSchedulerCounter() {
    setSavingTimer(true);
    try {
      const next = await updateScheduler({ reset_counter: true });
      onSchedulerUpdated(next);
    } finally {
      setSavingTimer(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Batch Configuration Card */}
      <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-base font-semibold text-text-primary">
              Pipeline Run Configuration
            </h2>
            <p className="text-xs text-text-muted mt-1">
              Six-stage OpenRouter + multi-provider web research orchestration. Paid models are{' '}
              {freeOnlyLocked ? 'blocked by strict zero-cost guard.' : 'allowed by user override.'}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {runs.length > 0 && (
              <select
                value={activeRun?.run_id ?? ''}
                onChange={(e) => {
                  const found = runs.find((r) => r.run_id === e.target.value);
                  if (found) onSelectRun(found);
                }}
                aria-label="Select pipeline run"
                className="h-9 px-3 rounded-lg border border-border bg-bg-primary text-xs font-mono text-text-primary"
              >
                {runs.map((r) => (
                  <option key={r.run_id} value={r.run_id}>
                    {r.run_id} · {r.config.target_category} ({r.status})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="lg:col-span-2 space-y-1.5">
            <label className="text-xs font-medium text-text-secondary block">
              Default OpenRouter Model (override per stage in Model Settings)
            </label>
            <ModelSelector
              models={models}
              loading={modelsLoading}
              error={modelsError}
              value={defaultModel}
              freeOnlyLocked={freeOnlyLocked}
              disabled={isRunning}
              onChange={setDefaultModel}
              onRefresh={onRefreshModels}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="category-select"
              className="text-xs font-medium text-text-secondary block"
            >
              Category Focus
            </label>
            <select
              id="category-select"
              value={category}
              disabled={isRunning}
              onChange={(e) => setCategory(e.target.value as PlayCategory)}
              className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-sm text-text-primary"
            >
              <option value="Random">All 6 Categories (Balanced)</option>
              {OFFICIAL_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="batch-size"
                className="text-xs font-medium text-text-secondary block"
              >
                Batch Size
              </label>
              <input
                id="batch-size"
                type="number"
                min={1}
                max={20}
                value={batchSize}
                disabled={isRunning}
                onChange={(e) =>
                  setBatchSize(Math.min(20, Math.max(1, Number(e.target.value) || 1)))
                }
                className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-sm text-text-primary tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="max-retries"
                className="text-xs font-medium text-text-secondary block"
              >
                Edit Retries
              </label>
              <input
                id="max-retries"
                type="number"
                min={0}
                max={5}
                value={maxRetries}
                disabled={isRunning}
                onChange={(e) =>
                  setMaxRetries(Math.min(5, Math.max(0, Number(e.target.value) || 0)))
                }
                className="w-full h-10 px-3 rounded-lg border border-border bg-bg-primary text-sm text-text-primary tabular-nums"
              />
            </div>
          </div>
        </div>

        {/* Execution Mode + Action Buttons */}
        <div className="pt-4 border-t border-border-light flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setExecutionMode('full')}
              disabled={isRunning}
              className={`px-3 py-1.5 rounded-lg border text-xs font-medium ${
                executionMode === 'full'
                  ? 'border-accent-primary bg-bg-tertiary text-text-primary'
                  : 'border-border-light text-text-muted hover:text-text-primary'
              }`}
            >
              Full 6-Stage Run
            </button>
            <button
              type="button"
              onClick={() => setExecutionMode('step')}
              disabled={isRunning}
              className={`px-3 py-1.5 rounded-lg border text-xs font-medium ${
                executionMode === 'step'
                  ? 'border-accent-primary bg-bg-tertiary text-text-primary'
                  : 'border-border-light text-text-muted hover:text-text-primary'
              }`}
            >
              Step-by-Step (Pause After Each Stage)
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {!isRunning && (
              <button
                type="button"
                disabled={submitting}
                onClick={handleStartRun}
                className="px-4 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                {executionMode === 'step' ? 'Start Stage 1' : 'Start Batch Run'}
              </button>
            )}

            {isRunning && (
              <>
                <button
                  type="button"
                  onClick={handlePause}
                  className="px-3.5 py-2 rounded-lg border border-warning/50 text-warning text-xs font-medium inline-flex items-center gap-1.5 hover:bg-bg-hover"
                >
                  <Pause className="w-3.5 h-3.5" />
                  Pause After Stage
                </button>
                <button
                  type="button"
                  onClick={handleStop}
                  className="px-3.5 py-2 rounded-lg border border-danger/50 text-danger text-xs font-medium inline-flex items-center gap-1.5 hover:bg-bg-hover"
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop Run
                </button>
              </>
            )}

            {isPaused && activeRun && (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleStep}
                  className="px-3.5 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
                >
                  <StepForward className="w-3.5 h-3.5" />
                  Run Next Stage (Stage {activeRun.current_stage})
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleResume}
                  className="px-3.5 py-2 rounded-lg border border-border text-text-primary text-xs font-medium inline-flex items-center gap-1.5 hover:bg-bg-hover"
                >
                  <Play className="w-3.5 h-3.5" />
                  Resume Remaining
                </button>
                <button
                  type="button"
                  onClick={handleStop}
                  className="px-3 py-2 rounded-lg border border-danger/40 text-danger text-xs font-medium hover:bg-bg-hover"
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>

        {actionError && (
          <div className="rounded-lg border border-danger/40 bg-bg-primary px-4 py-3 text-xs text-danger flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{actionError}</span>
          </div>
        )}
      </section>

      {/* Live 6-Stage Progress & Single-Stage Test Strip */}
      {activeRun && (
        <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <h3 className="text-sm font-semibold text-text-primary">
                Run Telemetry · <span className="font-mono">{activeRun.run_id}</span>
              </h3>
              <p className="text-xs text-text-muted mt-0.5 tabular-nums">
                Status: <span className="text-text-primary font-medium">{activeRun.status}</span> ·{' '}
                {activeRun.provider_activity.searches_executed} searches ·{' '}
                {activeRun.provider_activity.pages_fetched} pages fetched ·{' '}
                {activeRun.provider_activity.cache_hits} cache hits ·{' '}
                {activeRun.provider_activity.model_calls} model calls
              </p>
            </div>
            <button
              type="button"
              onClick={onInspectReviewQueue}
              className="px-3 py-1.5 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs font-medium text-text-primary"
            >
              Inspect Candidates in Review Queue
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            {([1, 2, 3, 4, 5, 6] as const).map((s) => {
              const st = activeRun.stage_status[s];
              const count =
                s === 1
                  ? activeRun.stage_outputs.discoveries.length
                  : s === 2
                    ? activeRun.stage_outputs.accepted_discoveries.length
                    : s === 3
                      ? activeRun.stage_outputs.draft_questions.length
                      : s === 4
                        ? activeRun.stage_outputs.edited_questions.length
                        : s === 5
                          ? activeRun.stage_outputs.styled_questions.length
                          : activeRun.stage_outputs.approved_questions.length;
              const statusTextClass =
                st === 'completed'
                  ? 'text-success'
                  : st === 'running'
                    ? 'text-info'
                    : st === 'failed'
                      ? 'text-danger'
                      : 'text-text-muted';

              return (
                <div
                  key={s}
                  className="rounded-lg border border-border-light bg-bg-primary p-3 flex flex-col justify-between gap-2"
                >
                  <div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono text-text-muted">Stage {s}</span>
                      <span className={`font-medium capitalize ${statusTextClass}`}>{st}</span>
                    </div>
                    <div className="text-xs font-medium text-text-primary mt-1">
                      {STAGE_LABELS[s]}
                    </div>
                    <div className="text-[11px] font-mono text-text-muted mt-1 truncate">
                      {activeRun.config.stage_models[s]}
                    </div>
                  </div>
                  <div className="pt-2 border-t border-border-light flex items-center justify-between text-[11px]">
                    <span className="tabular-nums text-text-secondary">{count} items</span>
                    {!isRunning && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleSingleStage(s)}
                        className="text-info hover:underline disabled:opacity-40"
                      >
                        Run S{s}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {activeRun.error && (
            <div className="rounded-lg border border-danger/40 bg-bg-primary p-3 text-xs text-danger">
              Run halted: {activeRun.error}
            </div>
          )}
        </section>
      )}

      {/* Repeat Batch Timer Scheduler */}
      <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
              <Clock className="w-4 h-4 text-text-muted" />
              Repeat Batch Timer
            </h3>
            <p className="text-xs text-text-muted mt-1">
              Wait N minutes after a completed batch before automatically launching the next batch.
            </p>
          </div>
          <div className="text-xs tabular-nums text-text-muted">
            Completed: <span className="text-text-primary font-mono">{scheduler?.batches_completed ?? 0}</span>
            {scheduler?.enabled && countdownSeconds !== null && (
              <span className="ml-3 text-info font-mono">
                Next batch in {formatCountdown(countdownSeconds)}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
          <div className="space-y-1.5">
            <label htmlFor="timer-mins" className="text-xs text-text-secondary block">
              Wait Interval (Minutes)
            </label>
            <input
              id="timer-mins"
              type="number"
              min={1}
              max={1440}
              value={timerMinutes}
              onChange={(e) =>
                setTimerMinutes(Math.min(1440, Math.max(1, Number(e.target.value) || 1)))
              }
              className="w-full h-9 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary tabular-nums"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="max-batches" className="text-xs text-text-secondary block">
              Max Auto Batches (0 = unlimited)
            </label>
            <input
              id="max-batches"
              type="number"
              min={0}
              max={500}
              value={maxBatches}
              onChange={(e) =>
                setMaxBatches(Math.min(500, Math.max(0, Number(e.target.value) || 0)))
              }
              className="w-full h-9 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary tabular-nums"
            />
          </div>

          <div className="sm:col-span-2 flex items-center gap-2 flex-wrap">
            {scheduler?.enabled ? (
              <button
                type="button"
                disabled={savingTimer}
                onClick={() => handleToggleTimer(false)}
                className="px-4 h-9 rounded-lg border border-danger/50 text-danger text-xs font-medium hover:bg-bg-hover"
              >
                Disable Timer
              </button>
            ) : (
              <button
                type="button"
                disabled={savingTimer}
                onClick={() => handleToggleTimer(true)}
                className="px-4 h-9 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold hover:opacity-90"
              >
                Enable Auto-Repeat
              </button>
            )}
            <button
              type="button"
              disabled={savingTimer}
              onClick={handleResetSchedulerCounter}
              className="px-3 h-9 rounded-lg border border-border text-text-secondary text-xs hover:bg-bg-hover inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Counter
            </button>
          </div>
        </div>

        {scheduler?.last_error && (
          <div className="text-xs text-danger">Scheduler paused due to error: {scheduler.last_error}</div>
        )}
      </section>
    </div>
  );
}

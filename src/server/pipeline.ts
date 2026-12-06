import crypto from 'crypto';
import type {
  ExecutionMode,
  PipelineRun,
  PlayCategory,
  SchedulerState,
  StageModelMap,
  StageNumber,
  StageState,
} from '../shared/types.ts';
import { assertModelAllowed } from './openrouter.ts';
import { getPromptVersionsStamp } from './promptsManager.ts';
import { searchProviderManager } from './providers/SearchProviderManager.ts';
import {
  runStage1Discovery,
  runStage2Verification,
  runStage3Drafting,
  runStage4EditorialAudit,
  runStage5Styling,
  runStage6FinalAudit,
} from './stages.ts';
import { engineStore } from './storage/index.ts';

type RunListener = (run: PipelineRun) => void;
type SchedulerListener = (state: SchedulerState) => void;

const runSubscribers = new Map<string, Set<RunListener>>();
const schedulerSubscribers = new Set<SchedulerListener>();
const abortControllers = new Map<string, AbortController>();
const pauseRequestedRuns = new Set<string>();
let schedulerTimer: NodeJS.Timeout | null = null;

function createInitialStageStatus(): Record<StageNumber, StageState> {
  return {
    1: 'pending',
    2: 'pending',
    3: 'pending',
    4: 'pending',
    5: 'pending',
    6: 'pending',
  };
}

function emitRunUpdate(run: PipelineRun): void {
  const subs = runSubscribers.get(run.run_id);
  if (!subs) return;
  const snapshot = structuredClone(run);
  for (const listener of subs) {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber error
    }
  }
}

function emitSchedulerUpdate(state: SchedulerState): void {
  const snapshot = structuredClone(state);
  for (const listener of schedulerSubscribers) {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber error
    }
  }
}

export function subscribeToRun(runId: string, listener: RunListener): () => void {
  let set = runSubscribers.get(runId);
  if (!set) {
    set = new Set();
    runSubscribers.set(runId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      runSubscribers.delete(runId);
    }
  };
}

export function subscribeToScheduler(listener: SchedulerListener): () => void {
  schedulerSubscribers.add(listener);
  return () => {
    schedulerSubscribers.delete(listener);
  };
}

async function persistAndEmit(run: PipelineRun): Promise<void> {
  await engineStore.saveRun(run);
  emitRunUpdate(run);
}

async function executeSingleStageInternal(
  run: PipelineRun,
  stage: StageNumber,
  signal: AbortSignal,
): Promise<void> {
  run.current_stage = stage;
  run.stage_status[stage] = 'running';
  const startedAt = Date.now();
  run.stage_activity ??= {};
  run.stage_activity[stage] ??= {
    elapsed_ms: 0,
    searches_executed: 0,
    pages_fetched: 0,
    cache_hits: 0,
    model_calls: 0,
    providers_used: [],
  };
  await persistAndEmit(run);

  try {
    if (stage === 1) {
      await runStage1Discovery(run, signal);
    } else if (stage === 2) {
      await runStage2Verification(run, signal);
    } else if (stage === 3) {
      await runStage3Drafting(run, signal);
    } else if (stage === 4) {
      await runStage4EditorialAudit(run, signal);
    } else if (stage === 5) {
      await runStage5Styling(run, signal);
    } else if (stage === 6) {
      await runStage6FinalAudit(run, signal);
    }

    run.stage_status[stage] = 'completed';
    run.stage_activity[stage]!.elapsed_ms += Date.now() - startedAt;
    await persistAndEmit(run);
  } catch (err) {
    run.stage_activity[stage]!.elapsed_ms += Date.now() - startedAt;
    run.stage_status[stage] = 'failed';
    run.status = signal.aborted ? 'cancelled' : 'failed';
    run.completed_at = new Date().toISOString();
    run.error = err instanceof Error ? err.message : String(err);
    await persistAndEmit(run);
    throw err;
  }
}

function getNextPendingStage(run: PipelineRun): StageNumber | null {
  for (const s of [1, 2, 3, 4, 5, 6] as const) {
    if (run.stage_status[s] === 'pending' || run.stage_status[s] === 'failed') {
      return s;
    }
  }
  return null;
}

async function executeFromStage(run: PipelineRun, startStage: StageNumber): Promise<void> {
  const controller = new AbortController();
  abortControllers.set(run.run_id, controller);

  try {
    for (let s = startStage; s <= 6; s += 1) {
      const stage = s as StageNumber;
      if (controller.signal.aborted) {
        run.status = 'cancelled';
        run.completed_at = new Date().toISOString();
        await persistAndEmit(run);
        return;
      }

      if (pauseRequestedRuns.has(run.run_id)) {
        pauseRequestedRuns.delete(run.run_id);
        run.status = 'paused';
        await persistAndEmit(run);
        return;
      }

      await executeSingleStageInternal(run, stage, controller.signal);

      if (pauseRequestedRuns.has(run.run_id) && stage < 6) {
        pauseRequestedRuns.delete(run.run_id);
        run.current_stage = (stage + 1) as StageNumber;
        run.status = 'paused';
        await persistAndEmit(run);
        return;
      }

      if (run.config.execution_mode === 'step') {
        if (stage < 6) {
          run.current_stage = (stage + 1) as StageNumber;
          run.status = 'paused';
          await persistAndEmit(run);
          return;
        }
      }
    }

    run.status = 'completed';
    run.completed_at = new Date().toISOString();
    await persistAndEmit(run);
    await handleRunCompletedForScheduler(run);
  } catch {
    // Error status already persisted in executeSingleStageInternal
  } finally {
    abortControllers.delete(run.run_id);
    pauseRequestedRuns.delete(run.run_id);
  }
}

export async function startPipelineRun(params: {
  default_model?: string;
  stage_models?: Partial<StageModelMap>;
  target_category?: PlayCategory;
  batch_size?: number;
  max_retries?: number;
  execution_mode?: ExecutionMode;
}): Promise<PipelineRun> {
  const runs = await engineStore.getRuns();
  const active = runs.find((r) => r.status === 'running');
  if (active) {
    throw new Error(`Run ${active.run_id} is already running. Pause, step, or cancel it first.`);
  }

  const settings = engineStore.getSettings();
  const storageInfo = await engineStore.getStorageInfo();
  searchProviderManager.updateSettings(settings);
  searchProviderManager.resetRunCounters();

  const defaultModel = (params.default_model || settings.default_model).trim();
  const useDefaultEverywhere =
    params.default_model && params.default_model.trim() !== settings.default_model;
  const stageModels: StageModelMap = {
    1: params.stage_models?.[1]?.trim() || (useDefaultEverywhere ? defaultModel : settings.stage_models[1]) || defaultModel,
    2: params.stage_models?.[2]?.trim() || (useDefaultEverywhere ? defaultModel : settings.stage_models[2]) || defaultModel,
    3: params.stage_models?.[3]?.trim() || (useDefaultEverywhere ? defaultModel : settings.stage_models[3]) || defaultModel,
    4: params.stage_models?.[4]?.trim() || (useDefaultEverywhere ? defaultModel : settings.stage_models[4]) || defaultModel,
    5: params.stage_models?.[5]?.trim() || (useDefaultEverywhere ? defaultModel : settings.stage_models[5]) || defaultModel,
    6: params.stage_models?.[6]?.trim() || (useDefaultEverywhere ? defaultModel : settings.stage_models[6]) || defaultModel,
  };

  // Pre-flight zero-cost check before creating or persisting any run
  const uniqueModels = new Set<string>([defaultModel, ...Object.values(stageModels)]);
  for (const modelId of uniqueModels) {
    await assertModelAllowed(modelId, settings);
  }

  const now = new Date().toISOString();
  const runId = `RUN-${now.slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const run: PipelineRun = {
    run_id: runId,
    created_at: now,
    status: 'running',
    runtime_mode: settings.runtime_mode,
    storage_backend: storageInfo.activeBackend,
    config: {
      default_model: defaultModel,
      stage_models: stageModels,
      target_category: params.target_category ?? 'Random',
      batch_size: Math.min(20, Math.max(1, Math.round(params.batch_size ?? settings.default_batch_size))),
      max_retries: Math.min(5, Math.max(0, Math.round(params.max_retries ?? settings.default_editorial_retries))),
      execution_mode: params.execution_mode === 'step' ? 'step' : 'full',
      free_models_only: settings.free_models_only || !settings.allow_paid_models,
    },
    prompt_versions: getPromptVersionsStamp(),
    provider_activity: {
      searches_executed: 0,
      pages_fetched: 0,
      cache_hits: 0,
      providers_used: [],
      model_calls: 0,
    },
    current_stage: 1,
    stage_status: createInitialStageStatus(),
    stage_outputs: {
      discoveries: [],
      accepted_discoveries: [],
      draft_questions: [],
      edited_questions: [],
      styled_questions: [],
      approved_questions: [],
      fact_ledger_entries: [],
    },
    internal_summary: {
      discovered_count: 0,
      accepted_count: 0,
      drafted_count: 0,
      editorial_passed_count: 0,
      editorial_retries: 0,
      styled_count: 0,
      approved_count: 0,
      discarded_stage2: 0,
      rejected_stage4: 0,
      rejected_stage6: 0,
      humor_removed_stage6: 0,
      duplicate_blocked_stage6: 0,
    },
    internal_rejections: [],
  };

  await persistAndEmit(run);
  void executeFromStage(run, 1);
  return run;
}

export async function pausePipelineRun(runId: string): Promise<PipelineRun | null> {
  const run = await engineStore.getRunById(runId);
  if (!run) return null;
  if (run.status === 'running') {
    pauseRequestedRuns.add(runId);
  }
  return run;
}

export async function resumePipelineRun(runId: string): Promise<PipelineRun> {
  const run = await engineStore.getRunById(runId);
  if (!run) throw new Error('Run not found.');
  if (run.status !== 'paused' && run.status !== 'failed') {
    throw new Error(`Cannot resume run with status "${run.status}".`);
  }
  const nextStage = getNextPendingStage(run);
  if (!nextStage) {
    run.status = 'completed';
    run.completed_at = new Date().toISOString();
    await persistAndEmit(run);
    return run;
  }

  run.config.execution_mode = 'full';
  run.status = 'running';
  run.error = undefined;
  await persistAndEmit(run);
  void executeFromStage(run, nextStage);
  return run;
}

export async function stepPipelineRun(runId: string): Promise<PipelineRun> {
  const run = await engineStore.getRunById(runId);
  if (!run) throw new Error('Run not found.');
  if (run.status === 'running') {
    throw new Error('Run is currently executing. Wait for the active stage to finish.');
  }
  const nextStage = getNextPendingStage(run);
  if (!nextStage) {
    throw new Error('All 6 pipeline stages are already completed for this run.');
  }

  run.config.execution_mode = 'step';
  run.status = 'running';
  run.error = undefined;
  await persistAndEmit(run);

  const controller = new AbortController();
  abortControllers.set(run.run_id, controller);
  try {
    await executeSingleStageInternal(run, nextStage, controller.signal);
    if (nextStage === 6) {
      run.status = 'completed';
      run.completed_at = new Date().toISOString();
      await handleRunCompletedForScheduler(run);
    } else {
      run.current_stage = (nextStage + 1) as StageNumber;
      run.status = 'paused';
    }
    await persistAndEmit(run);
  } finally {
    abortControllers.delete(run.run_id);
  }
  return run;
}

export async function runSingleStageOnRun(
  runId: string,
  stage: StageNumber,
): Promise<PipelineRun> {
  const run = await engineStore.getRunById(runId);
  if (!run) throw new Error('Run not found.');
  if (run.status === 'running') {
    throw new Error('Run is currently executing.');
  }

  run.status = 'running';
  run.error = undefined;
  await persistAndEmit(run);

  const controller = new AbortController();
  abortControllers.set(run.run_id, controller);
  try {
    await executeSingleStageInternal(run, stage, controller.signal);
    if (stage === 6) {
      run.status = 'completed';
      run.completed_at = new Date().toISOString();
    } else {
      run.status = 'paused';
    }
    await persistAndEmit(run);
  } finally {
    abortControllers.delete(run.run_id);
  }
  return run;
}

export async function cancelPipelineRun(runId: string): Promise<void> {
  pauseRequestedRuns.delete(runId);
  const ctrl = abortControllers.get(runId);
  if (ctrl) {
    ctrl.abort();
  }
  const run = await engineStore.getRunById(runId);
  if (run && (run.status === 'running' || run.status === 'paused')) {
    run.status = 'cancelled';
    run.completed_at = new Date().toISOString();
    await persistAndEmit(run);
  }
}

// ---------- Repeat Batch Scheduler ----------
function clearSchedulerTimer(): void {
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }
}

async function scheduleNextCheck(state: SchedulerState): Promise<void> {
  clearSchedulerTimer();
  if (!state.enabled || !state.next_run_at) return;

  const delayMs = Math.max(1000, new Date(state.next_run_at).getTime() - Date.now());
  schedulerTimer = setTimeout(() => {
    void triggerScheduledBatch();
  }, delayMs);
}

async function triggerScheduledBatch(): Promise<void> {
  const state = engineStore.getSchedulerState();
  if (!state.enabled) return;

  const runs = await engineStore.getRuns();
  if (runs.some((r) => r.status === 'running')) {
    const retryAt = new Date(Date.now() + 15_000).toISOString();
    const updated: SchedulerState = { ...state, next_run_at: retryAt };
    await engineStore.saveSchedulerState(updated);
    emitSchedulerUpdate(updated);
    await scheduleNextCheck(updated);
    return;
  }

  try {
    const run = await startPipelineRun({
      default_model: state.model,
      target_category: state.target_category,
      batch_size: state.batch_size,
      max_retries: state.max_retries,
      execution_mode: 'full',
    });
    const updated: SchedulerState = {
      ...state,
      last_run_id: run.run_id,
      last_error: null,
      next_run_at: null,
    };
    await engineStore.saveSchedulerState(updated);
    emitSchedulerUpdate(updated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const updated: SchedulerState = {
      ...state,
      enabled: false,
      last_error: msg,
      next_run_at: null,
    };
    await engineStore.saveSchedulerState(updated);
    emitSchedulerUpdate(updated);
  }
}

async function handleRunCompletedForScheduler(run: PipelineRun): Promise<void> {
  const state = engineStore.getSchedulerState();
  if (!state.enabled) return;

  const nextCompleted = state.batches_completed + 1;
  const reachedCap = state.max_batches > 0 && nextCompleted >= state.max_batches;

  const nextState: SchedulerState = {
    ...state,
    batches_completed: nextCompleted,
    last_run_id: run.run_id,
    last_error: null,
    enabled: reachedCap ? false : true,
    next_run_at: reachedCap
      ? null
      : new Date(Date.now() + Math.max(1, state.interval_minutes) * 60_000).toISOString(),
  };

  await engineStore.saveSchedulerState(nextState);
  emitSchedulerUpdate(nextState);
  if (nextState.enabled) {
    await scheduleNextCheck(nextState);
  }
}

export async function initScheduler(): Promise<void> {
  // Recover any stale runs left in 'running' state after a server restart
  const runs = await engineStore.getRuns();
  for (const run of runs) {
    if (run.status === 'running') {
      run.status = 'failed';
      run.completed_at = new Date().toISOString();
      run.error = 'Server restarted while pipeline run was in progress.';
      await engineStore.saveRun(run);
    }
  }

  const state = engineStore.getSchedulerState();
  if (state.enabled && state.next_run_at) {
    await scheduleNextCheck(state);
  }
}

export async function updateSchedulerConfig(patch: {
  enabled?: boolean;
  interval_minutes?: number;
  max_batches?: number;
  model?: string;
  target_category?: PlayCategory;
  batch_size?: number;
  max_retries?: number;
  reset_counter?: boolean;
}): Promise<SchedulerState> {
  const current = engineStore.getSchedulerState();
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : current.enabled;
  const intervalMinutes =
    patch.interval_minutes !== undefined
      ? Math.min(1440, Math.max(1, Math.round(patch.interval_minutes)))
      : current.interval_minutes;

  const batchesCompleted = patch.reset_counter ? 0 : current.batches_completed;

  let nextRunAt = current.next_run_at;
  if (!nextEnabled) {
    nextRunAt = null;
  } else if (patch.enabled === true && !current.enabled) {
    nextRunAt = new Date(Date.now() + intervalMinutes * 60_000).toISOString();
  } else if (patch.interval_minutes !== undefined && nextEnabled && current.next_run_at) {
    nextRunAt = new Date(Date.now() + intervalMinutes * 60_000).toISOString();
  }

  const nextState: SchedulerState = {
    ...current,
    enabled: nextEnabled,
    interval_minutes: intervalMinutes,
    max_batches:
      patch.max_batches !== undefined
        ? Math.max(0, Math.round(patch.max_batches))
        : current.max_batches,
    batches_completed: batchesCompleted,
    model: patch.model?.trim() || current.model,
    target_category: patch.target_category ?? current.target_category,
    batch_size:
      patch.batch_size !== undefined
        ? Math.min(20, Math.max(1, Math.round(patch.batch_size)))
        : current.batch_size,
    max_retries:
      patch.max_retries !== undefined
        ? Math.min(5, Math.max(0, Math.round(patch.max_retries)))
        : current.max_retries,
    next_run_at: nextRunAt,
    last_error: patch.enabled ? null : current.last_error,
  };

  await engineStore.saveSchedulerState(nextState);
  emitSchedulerUpdate(nextState);
  await scheduleNextCheck(nextState);
  return nextState;
}

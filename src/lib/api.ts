import type {
  ActiveStorageInfo,
  DashboardOverview,
  DeduplicatedSource,
  EngineSettings,
  ExecutionMode,
  FactLedgerEntry,
  LedgerDuplicateCheckResult,
  ModelRequestRecord,
  OpenRouterModelInfo,
  PipelineRun,
  PlayCategory,
  ProviderDashboardItem,
  ProviderHealth,
  PublicGameQuestion,
  QuestionProvenance,
  SchedulerState,
  SearchCacheStats,
  SearchProviderId,
  SearchResult,
  StageModelMap,
  StageNumber,
  StagePromptRecord,
} from '../shared/types';

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed with status ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export function isSafeExternalUrl(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function fetchOverview(): Promise<DashboardOverview> {
  const res = await fetch('/api/overview');
  return parseJsonResponse<DashboardOverview>(res);
}

export async function fetchRuns(): Promise<PipelineRun[]> {
  const res = await fetch('/api/runs');
  const data = await parseJsonResponse<{ runs: PipelineRun[] }>(res);
  return data.runs;
}

export async function fetchRunById(runId: string): Promise<PipelineRun> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
  const data = await parseJsonResponse<{ run: PipelineRun }>(res);
  return data.run;
}

export async function startRun(params: {
  default_model?: string;
  stage_models?: Partial<StageModelMap>;
  target_category: PlayCategory;
  batch_size: number;
  max_retries: number;
  execution_mode?: ExecutionMode;
}): Promise<PipelineRun> {
  const res = await fetch('/api/runs/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonResponse<{ run: PipelineRun }>(res);
  return data.run;
}

export async function cancelRun(runId: string): Promise<void> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
  });
  await parseJsonResponse<{ ok: boolean }>(res);
}

export async function pauseRun(runId: string): Promise<PipelineRun> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/pause`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ run: PipelineRun }>(res);
  return data.run;
}

export async function resumeRun(runId: string): Promise<PipelineRun> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/resume`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ run: PipelineRun }>(res);
  return data.run;
}

export async function stepRun(runId: string): Promise<PipelineRun> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/step`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ run: PipelineRun }>(res);
  return data.run;
}

export async function runSingleStage(
  runId: string,
  stage: StageNumber,
): Promise<PipelineRun> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/stage/${stage}`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ run: PipelineRun }>(res);
  return data.run;
}

export async function fetchScheduler(): Promise<SchedulerState> {
  const res = await fetch('/api/scheduler');
  const data = await parseJsonResponse<{ scheduler: SchedulerState }>(res);
  return data.scheduler;
}

export async function updateScheduler(patch: {
  enabled?: boolean;
  interval_minutes?: number;
  max_batches?: number;
  model?: string;
  target_category?: PlayCategory;
  batch_size?: number;
  max_retries?: number;
  reset_counter?: boolean;
}): Promise<SchedulerState> {
  const res = await fetch('/api/scheduler', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await parseJsonResponse<{ scheduler: SchedulerState }>(res);
  return data.scheduler;
}

export async function fetchQuestions(filters?: {
  category?: string;
  subcategory?: string;
  difficulty?: string;
  search?: string;
  sort?: string;
}): Promise<PublicGameQuestion[]> {
  const params = new URLSearchParams();
  if (filters?.category) params.set('category', filters.category);
  if (filters?.subcategory) params.set('subcategory', filters.subcategory);
  if (filters?.difficulty) params.set('difficulty', filters.difficulty);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.sort) params.set('sort', filters.sort);
  const query = params.toString();
  const res = await fetch(`/api/questions${query ? `?${query}` : ''}`);
  const data = await parseJsonResponse<{ questions: PublicGameQuestion[] }>(res);
  return data.questions;
}

export async function exportQuestionsJson(options?: {
  category?: string;
  format?: 'array' | 'mapping';
}): Promise<unknown> {
  const params = new URLSearchParams();
  if (options?.category) params.set('category', options.category);
  if (options?.format) params.set('format', options.format);
  const query = params.toString();
  const res = await fetch(`/api/questions/export${query ? `?${query}` : ''}`);
  return parseJsonResponse<unknown>(res);
}

export async function importQuestionsJson(payload: unknown): Promise<{
  importedCount: number;
  skippedDuplicates: number;
  invalidCount: number;
  questions: PublicGameQuestion[];
}> {
  const res = await fetch('/api/questions/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<{
    importedCount: number;
    skippedDuplicates: number;
    invalidCount: number;
    questions: PublicGameQuestion[];
  }>(res);
}

export async function fetchQuestionProvenance(
  questionId: string,
): Promise<QuestionProvenance> {
  const res = await fetch(`/api/questions/${encodeURIComponent(questionId)}/provenance`);
  const data = await parseJsonResponse<{ provenance: QuestionProvenance }>(res);
  return data.provenance;
}

export async function fetchLedger(filters?: {
  category?: string;
  search?: string;
}): Promise<FactLedgerEntry[]> {
  const params = new URLSearchParams();
  if (filters?.category) params.set('category', filters.category);
  if (filters?.search) params.set('search', filters.search);
  const query = params.toString();
  const res = await fetch(`/api/ledger${query ? `?${query}` : ''}`);
  const data = await parseJsonResponse<{ entries: FactLedgerEntry[] }>(res);
  return data.entries;
}

export async function checkLedgerDuplicate(params: {
  fact_statement: string;
  subject_entities?: string[];
}): Promise<LedgerDuplicateCheckResult> {
  const res = await fetch('/api/ledger/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<LedgerDuplicateCheckResult>(res);
}

export async function fetchProviders(): Promise<{
  providers: ProviderDashboardItem[];
  cacheStats: SearchCacheStats;
}> {
  const res = await fetch('/api/providers');
  return parseJsonResponse<{
    providers: ProviderDashboardItem[];
    cacheStats: SearchCacheStats;
  }>(res);
}

export async function testProviderConnection(id: SearchProviderId): Promise<{
  health: ProviderHealth;
  providers: ProviderDashboardItem[];
}> {
  const res = await fetch(`/api/providers/${encodeURIComponent(id)}/test`, {
    method: 'POST',
  });
  return parseJsonResponse<{
    health: ProviderHealth;
    providers: ProviderDashboardItem[];
  }>(res);
}

export async function toggleProviderEnabled(
  id: SearchProviderId,
  enabled: boolean,
): Promise<{
  settings: EngineSettings;
  providers: ProviderDashboardItem[];
}> {
  const res = await fetch(`/api/providers/${encodeURIComponent(id)}/toggle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  return parseJsonResponse<{
    settings: EngineSettings;
    providers: ProviderDashboardItem[];
  }>(res);
}

export async function runLiveSearchTest(params: {
  query: string;
  providerId?: SearchProviderId | 'auto';
  maxResults?: number;
  forceRefresh?: boolean;
}): Promise<{
  mode: 'single' | 'multi';
  providerId?: SearchProviderId;
  cached?: boolean;
  results?: SearchResult[];
  providersUsed?: SearchProviderId[];
  cacheHits?: number;
  errors?: Array<{ providerId: SearchProviderId; error: string }>;
  sources?: DeduplicatedSource[];
  cacheStats: SearchCacheStats;
}> {
  const res = await fetch('/api/search/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return parseJsonResponse(res);
}

export async function clearSearchCache(): Promise<SearchCacheStats> {
  const res = await fetch('/api/cache/clear', { method: 'POST' });
  const data = await parseJsonResponse<{ ok: boolean; cacheStats: SearchCacheStats }>(res);
  return data.cacheStats;
}

export async function createSqliteBackup(): Promise<string> {
  const res = await fetch('/api/backup', { method: 'POST' });
  const data = await parseJsonResponse<{ ok: boolean; backupPath: string }>(res);
  return data.backupPath;
}

export async function fetchOpenRouterModels(
  refresh = false,
  toolsOnly = false,
): Promise<OpenRouterModelInfo[]> {
  const params = new URLSearchParams();
  if (refresh) params.set('refresh', 'true');
  if (toolsOnly) params.set('toolsOnly', 'true');
  const q = params.toString();
  const res = await fetch(`/api/openrouter/models${q ? `?${q}` : ''}`);
  const data = await parseJsonResponse<{ models: OpenRouterModelInfo[] }>(res);
  return data.models;
}

export async function fetchModelRequests(limit = 60): Promise<ModelRequestRecord[]> {
  const res = await fetch(`/api/openrouter/requests?limit=${limit}`);
  const data = await parseJsonResponse<{ requests: ModelRequestRecord[] }>(res);
  return data.requests;
}

export async function fetchPrompts(): Promise<StagePromptRecord[]> {
  const res = await fetch('/api/prompts');
  const data = await parseJsonResponse<{ prompts: StagePromptRecord[] }>(res);
  return data.prompts;
}

export async function savePrompt(
  stage: StageNumber,
  content: string,
  note?: string,
): Promise<StagePromptRecord> {
  const res = await fetch(`/api/prompts/${stage}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, note }),
  });
  const data = await parseJsonResponse<{ prompt: StagePromptRecord }>(res);
  return data.prompt;
}

export async function restorePrompt(
  stage: StageNumber,
  version: number,
): Promise<StagePromptRecord> {
  const res = await fetch(`/api/prompts/${stage}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version }),
  });
  const data = await parseJsonResponse<{ prompt: StagePromptRecord }>(res);
  return data.prompt;
}

export async function fetchSettings(): Promise<{
  settings: EngineSettings;
  storage: ActiveStorageInfo;
  secretsConfigured: DashboardOverview['secretsConfigured'];
}> {
  const res = await fetch('/api/settings');
  return parseJsonResponse(res);
}

export async function saveSettings(
  patch: Partial<EngineSettings>,
): Promise<{
  settings: EngineSettings;
  storage: ActiveStorageInfo;
  providers: ProviderDashboardItem[];
}> {
  const res = await fetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseJsonResponse(res);
}

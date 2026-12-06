import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import {
  OFFICIAL_CATEGORIES,
  type DashboardOverview,
  type Difficulty,
  type EngineSettings,
  type ExecutionMode,
  type OfficialCategory,
  type PlayCategory,
  type SearchProviderId,
  type StageModelMap,
  type StageNumber,
} from './src/shared/types.ts';
import { getRedactedSecretStatus } from './src/server/config.ts';
import { fetchOpenRouterModels } from './src/server/openrouter.ts';
import {
  cancelPipelineRun,
  initScheduler,
  pausePipelineRun,
  resumePipelineRun,
  runSingleStageOnRun,
  startPipelineRun,
  stepPipelineRun,
  subscribeToRun,
  subscribeToScheduler,
  updateSchedulerConfig,
} from './src/server/pipeline.ts';
import {
  getAllPrompts,
  restorePromptVersion,
  updatePrompt,
} from './src/server/promptsManager.ts';
import { searchProviderManager } from './src/server/providers/SearchProviderManager.ts';
import { searchCacheStore } from './src/server/searchCache.ts';
import {
  engineStore,
  evaluateFactAgainstLedger,
  isValidCategory,
  toPublicTriviaQuestion,
} from './src/server/storage/index.ts';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST?.trim() || '127.0.0.1';
const IS_PROD = process.env.NODE_ENV === 'production';

const VALID_PROVIDER_IDS: SearchProviderId[] = [
  'free-search-mcp',
  'searxng-mcp',
  'exa-mcp',
  'tavily',
];

function isValidProviderId(id: string): id is SearchProviderId {
  return (VALID_PROVIDER_IDS as string[]).includes(id);
}

function parseStageParam(raw: string): StageNumber | null {
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 1 && num <= 6) {
    return num as StageNumber;
  }
  return null;
}

async function bootstrap() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (IS_PROD) {
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "base-uri 'self'",
          "object-src 'none'",
          "frame-ancestors 'none'",
          "form-action 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' data: https://fonts.gstatic.com",
          "img-src 'self' data: blob: https:",
          "connect-src 'self'",
        ].join('; '),
      );
    }
    next();
  });
  app.use(express.json({ limit: '10mb' }));

  // Sync runtime search settings on startup
  searchProviderManager.updateSettings(engineStore.getSettings());

  app.get('/api/health', async (_req: Request, res: Response) => {
    const storage = await engineStore.getStorageInfo();
    const settings = engineStore.getSettings();
    res.json({
      ok: true,
      runtimeMode: settings.runtime_mode,
      activeBackend: storage.activeBackend,
      freeModelsOnly: settings.free_models_only,
    });
  });

  app.get('/api/overview', async (_req: Request, res: Response) => {
    try {
      const [questions, ledger, runs, storage, providers] = await Promise.all([
        engineStore.getQuestions(),
        engineStore.getLedger(),
        engineStore.getRuns(),
        engineStore.getStorageInfo(),
        searchProviderManager.getDashboardItems(),
      ]);
      const settings = engineStore.getSettings();
      const cacheStats = searchCacheStore.getStats();

      const categoryCounts = OFFICIAL_CATEGORIES.reduce(
        (acc, cat) => {
          acc[cat] = 0;
          return acc;
        },
        {} as Record<OfficialCategory, number>,
      );
      const difficultyCounts: Record<Difficulty, number> = {
        easy: 0,
        medium: 0,
        hard: 0,
      };

      for (const q of questions) {
        if (isValidCategory(q.category)) {
          categoryCounts[q.category] += 1;
        }
        if (q.difficulty in difficultyCounts) {
          difficultyCounts[q.difficulty] += 1;
        }
      }

      const totals = runs.reduce(
        (acc, r) => {
          acc.discoveries += r.internal_summary.discovered_count;
          acc.acceptedDiscoveries += r.internal_summary.accepted_count;
          acc.draftQuestions += r.internal_summary.drafted_count;
          acc.editedQuestions += r.internal_summary.editorial_passed_count;
          acc.styledQuestions += r.internal_summary.styled_count;
          acc.approvedQuestions += r.internal_summary.approved_count;
          return acc;
        },
        {
          discoveries: 0,
          acceptedDiscoveries: 0,
          draftQuestions: 0,
          editedQuestions: 0,
          styledQuestions: 0,
          approvedQuestions: 0,
          ledgerFacts: ledger.length,
        },
      );

      const activeRun =
        runs.find((r) => r.status === 'running' || r.status === 'paused') ?? runs[0] ?? null;
      const requests = activeRun ? engineStore.getModelRequests(200)
        .filter((r) => r.run_id === activeRun.run_id)
        .sort((a, b) => a.created_at.localeCompare(b.created_at)) : [];
      const stageModelTelemetry: DashboardOverview['stageModelTelemetry'] = {};
      for (const request of requests) {
        if (!request.stage) continue;
        const summary = stageModelTelemetry[request.stage] ?? {
          models: [], requests: 0, total_latency_ms: 0, average_latency_ms: 0,
          errors: 0, retries: 0, interaction_methods: [],
        };
        if (!summary.models.includes(request.model)) summary.models.push(request.model);
        if (!summary.interaction_methods.includes(request.interaction_method)) {
          summary.interaction_methods.push(request.interaction_method);
        }
        summary.requests += 1;
        summary.total_latency_ms += request.latency_ms;
        if (request.status !== 'success') {
          summary.errors += 1;
          if (requests.some((later) =>
            later.created_at > request.created_at &&
            later.stage === request.stage &&
            later.model === request.model
          )) summary.retries += 1;
        }
        summary.average_latency_ms = Math.round(summary.total_latency_ms / summary.requests);
        stageModelTelemetry[request.stage] = summary;
      }

      const payload: DashboardOverview = {
        categories: OFFICIAL_CATEGORIES,
        questionCount: questions.length,
        ledgerCount: ledger.length,
        runCount: runs.length,
        activeRunId: runs.find((r) => r.status === 'running')?.run_id ?? null,
        activeRun,
        totals,
        categoryCounts,
        difficultyCounts,
        storage,
        cacheStats,
        providers,
        stageModelTelemetry,
        settings,
        secretsConfigured: getRedactedSecretStatus(),
      };

      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load dashboard overview.',
      });
    }
  });

  // Question Bank & Part 9 Export / Import
  app.get('/api/questions', async (req: Request, res: Response) => {
    try {
      const category = typeof req.query.category === 'string' ? req.query.category : '';
      const subcategory =
        typeof req.query.subcategory === 'string' ? req.query.subcategory.trim().toLowerCase() : '';
      const difficulty = typeof req.query.difficulty === 'string' ? req.query.difficulty : '';
      const search =
        typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const sort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';

      let questions = await engineStore.getQuestions();

      if (category && category !== 'All' && category !== 'Random') {
        questions = questions.filter((q) => q.category === category);
      }
      if (subcategory && subcategory !== 'all') {
        questions = questions.filter((q) => q.subcategory.toLowerCase().includes(subcategory));
      }
      if (difficulty && difficulty.toLowerCase() !== 'all') {
        const targetDiff = difficulty.toLowerCase();
        questions = questions.filter((q) => q.difficulty === targetDiff);
      }
      if (search) {
        questions = questions.filter(
          (q) =>
            q.question.toLowerCase().includes(search) ||
            q.presentation.questionStyled.toLowerCase().includes(search) ||
            q.subcategory.toLowerCase().includes(search) ||
            q.explanation.toLowerCase().includes(search) ||
            q.tags.some((t) => t.toLowerCase().includes(search)),
        );
      }

      if (sort === 'category') {
        questions = [...questions].sort(
          (a, b) => a.category.localeCompare(b.category) || a.subcategory.localeCompare(b.subcategory),
        );
      } else if (sort === 'difficulty') {
        const order: Record<Difficulty, number> = { easy: 0, medium: 1, hard: 2 };
        questions = [...questions].sort((a, b) => order[a.difficulty] - order[b.difficulty]);
      }

      res.json({ questions: questions.map(toPublicTriviaQuestion) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to fetch questions.',
      });
    }
  });

  app.get('/api/questions/export', async (req: Request, res: Response) => {
    try {
      const category = typeof req.query.category === 'string' ? req.query.category : '';
      const format = typeof req.query.format === 'string' ? req.query.format : 'array';
      const download = req.query.download === 'true';

      let questions = (await engineStore.getQuestions()).map(toPublicTriviaQuestion);
      if (category && category !== 'All' && category !== 'Random') {
        questions = questions.filter((q) => q.category === category);
      }

      if (download) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="trivia-pack-${new Date().toISOString().slice(0, 10)}.json"`,
        );
      }

      if (format === 'mapping') {
        const idMapping = questions.map((q) => ({
          question_id: q.id,
          category: q.category,
          subcategory: q.subcategory,
          question_preview: q.question.slice(0, 80),
        }));
        res.json({ questions, idMapping });
        return;
      }

      // Root-level JSON array matching Part 9 specification
      res.json(questions);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Export failed.',
      });
    }
  });

  app.get('/api/questions/:id/provenance', async (req: Request, res: Response) => {
    const id = String(req.params.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'Question ID is required.' });
      return;
    }
    const provenance = await engineStore.getProvenanceByQuestionId(id);
    if (!provenance) {
      res.status(404).json({ error: 'Provenance record not found.' });
      return;
    }
    res.json({ provenance });
  });

  app.post('/api/questions/import', async (req: Request, res: Response) => {
    try {
      const result = await engineStore.importGameQuestions(req.body);
      res.status(201).json({
        importedCount: result.importedQuestions.length,
        skippedDuplicates: result.skippedDuplicates,
        invalidCount: result.invalidCount,
        questions: result.importedQuestions,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to import questions JSON.',
      });
    }
  });

  // Persistent Fact-Usage Ledger (No silent deletion)
  app.get('/api/ledger', async (req: Request, res: Response) => {
    try {
      const category = typeof req.query.category === 'string' ? req.query.category : '';
      const search =
        typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

      let entries = await engineStore.getLedger();
      if (category && category !== 'All') {
        entries = entries.filter((e) => e.category === category);
      }
      if (search) {
        entries = entries.filter(
          (e) =>
            e.fact_statement.toLowerCase().includes(search) ||
            e.subcategory.toLowerCase().includes(search) ||
            e.subject_entities.some((ent) => ent.toLowerCase().includes(search)) ||
            e.discovery_id.toLowerCase().includes(search) ||
            e.question_id.toLowerCase().includes(search),
        );
      }

      res.json({ entries });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load fact ledger.',
      });
    }
  });

  app.post('/api/ledger/check', async (req: Request, res: Response) => {
    const body = req.body as { fact_statement?: unknown; subject_entities?: unknown };
    const statement =
      typeof body?.fact_statement === 'string' ? body.fact_statement.trim() : '';
    if (!statement || statement.length < 5) {
      res.status(400).json({ error: 'Provide a factual statement of at least 5 characters.' });
      return;
    }
    const entities = Array.isArray(body?.subject_entities)
      ? body.subject_entities.map(String).filter(Boolean)
      : [];

    const ledger = await engineStore.getLedger();
    res.json(evaluateFactAgainstLedger(statement, ledger, entities));
  });

  // Search Providers, Live Search Test, Cache & Backup
  app.get('/api/providers', async (_req: Request, res: Response) => {
    try {
      const providers = await searchProviderManager.getDashboardItems();
      const cacheStats = searchCacheStore.getStats();
      res.json({ providers, cacheStats });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load search providers.',
      });
    }
  });

  app.post('/api/providers/:id/test', async (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    if (!isValidProviderId(id)) {
      res.status(404).json({ error: `Unknown search provider: ${id}` });
      return;
    }
    try {
      const health = await searchProviderManager.testProviderConnection(id);
      const providers = await searchProviderManager.getDashboardItems();
      res.json({ health, providers });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Provider health check failed.',
      });
    }
  });

  app.post('/api/providers/:id/toggle', async (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    if (!isValidProviderId(id)) {
      res.status(404).json({ error: `Unknown search provider: ${id}` });
      return;
    }
    const body = req.body as { enabled?: unknown };
    const enabled = Boolean(body?.enabled);
    const current = engineStore.getSettings();
    const updated = await engineStore.saveSettings({
      provider_enabled: {
        ...current.provider_enabled,
        [id]: enabled,
      },
    });
    searchProviderManager.updateSettings(updated);
    const providers = await searchProviderManager.getDashboardItems();
    res.json({ settings: updated, providers });
  });

  app.post('/api/search/test', async (req: Request, res: Response) => {
    const body = req.body as {
      query?: unknown;
      providerId?: unknown;
      maxResults?: unknown;
      forceRefresh?: unknown;
    };
    const query = typeof body?.query === 'string' ? body.query.trim() : '';
    if (!query || query.length < 2) {
      res.status(400).json({ error: 'Provide a search query of at least 2 characters.' });
      return;
    }
    const maxResults =
      typeof body?.maxResults === 'number'
        ? Math.min(10, Math.max(1, Math.round(body.maxResults)))
        : 5;
    const forceRefresh = Boolean(body?.forceRefresh);
    const providerIdRaw =
      typeof body?.providerId === 'string' ? body.providerId.trim() : '';

    try {
      if (providerIdRaw && providerIdRaw !== 'auto') {
        if (!isValidProviderId(providerIdRaw)) {
          res.status(400).json({ error: `Invalid providerId: ${providerIdRaw}` });
          return;
        }
        const single = await searchProviderManager.searchSingleProvider(providerIdRaw, {
          query,
          objective: `Manual provider test query: ${query}`,
          maxResults,
          forceRefresh,
        });
        res.json({
          mode: 'single',
          providerId: providerIdRaw,
          cached: single.cached,
          results: single.results,
          cacheStats: searchCacheStore.getStats(),
        });
        return;
      }

      const stageRes = await searchProviderManager.searchForStage(2, {
        query,
        objective: `Manual multi-provider search test: ${query}`,
        maxResults,
        forceRefresh,
      });
      res.json({
        mode: 'multi',
        providersUsed: stageRes.providersUsed,
        cacheHits: stageRes.cacheHits,
        errors: stageRes.errors,
        sources: stageRes.sources,
        cacheStats: searchCacheStore.getStats(),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Search test failed.',
      });
    }
  });

  app.get('/api/cache/stats', (_req: Request, res: Response) => {
    res.json({ cacheStats: searchCacheStore.getStats() });
  });

  app.post('/api/cache/clear', (_req: Request, res: Response) => {
    searchCacheStore.clearAll();
    res.json({ ok: true, cacheStats: searchCacheStore.getStats() });
  });

  app.post('/api/backup', (_req: Request, res: Response) => {
    try {
      const backupPath = engineStore.createBackupFile();
      res.json({
        ok: true,
        backupPath: path.relative(process.cwd(), backupPath) || backupPath,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Backup failed.',
      });
    }
  });

  // OpenRouter Model Catalog & Request History
  app.get('/api/openrouter/models', async (req: Request, res: Response) => {
    try {
      const forceRefresh = req.query.refresh === 'true';
      const toolsOnly = req.query.toolsOnly === 'true';
      let models = await fetchOpenRouterModels(forceRefresh);
      if (toolsOnly) {
        models = models.filter((m) => m.supports_tools);
      }
      res.json({ models });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to load OpenRouter models.',
      });
    }
  });

  app.get('/api/openrouter/requests', (req: Request, res: Response) => {
    const limitNum = Number(req.query.limit);
    const limit = Number.isFinite(limitNum) ? Math.min(200, Math.max(1, limitNum)) : 60;
    res.json({ requests: engineStore.getModelRequests(limit) });
  });

  // Prompt Manager
  app.get('/api/prompts', (_req: Request, res: Response) => {
    try {
      res.json({ prompts: getAllPrompts() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load stage prompts.',
      });
    }
  });

  app.put('/api/prompts/:stage', (req: Request, res: Response) => {
    const stage = parseStageParam(String(req.params.stage || ''));
    if (!stage) {
      res.status(400).json({ error: 'Stage must be an integer between 1 and 6.' });
      return;
    }
    const body = req.body as { content?: unknown; note?: unknown };
    const content = typeof body?.content === 'string' ? body.content : '';
    const note = typeof body?.note === 'string' ? body.note : undefined;
    try {
      const prompt = updatePrompt(stage, content, note);
      res.json({ prompt });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to update stage prompt.',
      });
    }
  });

  app.post('/api/prompts/:stage/restore', (req: Request, res: Response) => {
    const stage = parseStageParam(String(req.params.stage || ''));
    if (!stage) {
      res.status(400).json({ error: 'Stage must be an integer between 1 and 6.' });
      return;
    }
    const version = Number((req.body as { version?: unknown })?.version);
    if (!Number.isInteger(version) || version < 1) {
      res.status(400).json({ error: 'Valid version integer is required.' });
      return;
    }
    try {
      const prompt = restorePromptVersion(stage, version);
      res.json({ prompt });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to restore prompt version.',
      });
    }
  });

  // Settings
  app.get('/api/settings', async (_req: Request, res: Response) => {
    const settings = engineStore.getSettings();
    const storage = await engineStore.getStorageInfo();
    res.json({
      settings,
      storage,
      secretsConfigured: getRedactedSecretStatus(),
    });
  });

  app.put('/api/settings', async (req: Request, res: Response) => {
    try {
      const body = req.body as Partial<EngineSettings>;
      const current = engineStore.getSettings();

      const patch: Partial<EngineSettings> = {};
      if (body.runtime_mode === 'preview' || body.runtime_mode === 'local') {
        patch.runtime_mode = body.runtime_mode;
      }
      if (
        body.storage_backend === 'auto' ||
        body.storage_backend === 'sqlite' ||
        body.storage_backend === 'supabase'
      ) {
        patch.storage_backend = body.storage_backend;
      }
      if (typeof body.default_model === 'string' && body.default_model.trim()) {
        patch.default_model = body.default_model.trim().slice(0, 180);
      }
      if (body.stage_models && typeof body.stage_models === 'object') {
        const nextMap: StageModelMap = { ...current.stage_models };
        for (const s of [1, 2, 3, 4, 5, 6] as const) {
          const val = (body.stage_models as Record<number, unknown>)[s];
          if (typeof val === 'string' && val.trim()) {
            nextMap[s] = val.trim().slice(0, 180);
          }
        }
        patch.stage_models = nextMap;
      }
      if (typeof body.allow_paid_models === 'boolean') {
        patch.allow_paid_models = body.allow_paid_models;
      }
      if (typeof body.free_models_only === 'boolean') {
        // Never allow free_models_only to turn off unless allow_paid_models is also explicitly enabled
        const allowPaid = patch.allow_paid_models ?? current.allow_paid_models;
        patch.free_models_only = allowPaid ? body.free_models_only : true;
      }
      if (typeof body.allow_paid_search === 'boolean') {
        patch.allow_paid_search = body.allow_paid_search;
      }
      if (Array.isArray(body.provider_priority)) {
        const filtered = body.provider_priority.filter(isValidProviderId);
        if (filtered.length > 0) {
          for (const pid of VALID_PROVIDER_IDS) {
            if (!filtered.includes(pid)) filtered.push(pid);
          }
          patch.provider_priority = filtered;
        }
      }
      if (body.provider_enabled && typeof body.provider_enabled === 'object') {
        const nextEnabled = { ...current.provider_enabled };
        for (const pid of VALID_PROVIDER_IDS) {
          if (typeof body.provider_enabled[pid] === 'boolean') {
            nextEnabled[pid] = body.provider_enabled[pid];
          }
        }
        patch.provider_enabled = nextEnabled;
      }
      if (typeof body.tavily_monthly_budget === 'number' && Number.isFinite(body.tavily_monthly_budget)) {
        patch.tavily_monthly_budget = Math.min(100000, Math.max(1, Math.round(body.tavily_monthly_budget)));
      }
      if (typeof body.search_cache_ttl_minutes === 'number' && Number.isFinite(body.search_cache_ttl_minutes)) {
        patch.search_cache_ttl_minutes = Math.min(10080, Math.max(1, Math.round(body.search_cache_ttl_minutes)));
      }
      if (typeof body.page_cache_ttl_hours === 'number' && Number.isFinite(body.page_cache_ttl_hours)) {
        patch.page_cache_ttl_hours = Math.min(720, Math.max(1, Math.round(body.page_cache_ttl_hours)));
      }
      if (typeof body.max_search_retries === 'number' && Number.isFinite(body.max_search_retries)) {
        patch.max_search_retries = Math.min(5, Math.max(0, Math.round(body.max_search_retries)));
      }
      if (typeof body.max_model_retries === 'number' && Number.isFinite(body.max_model_retries)) {
        patch.max_model_retries = Math.min(5, Math.max(0, Math.round(body.max_model_retries)));
      }
      if (typeof body.default_batch_size === 'number' && Number.isFinite(body.default_batch_size)) {
        patch.default_batch_size = Math.min(20, Math.max(1, Math.round(body.default_batch_size)));
      }
      if (typeof body.default_editorial_retries === 'number' && Number.isFinite(body.default_editorial_retries)) {
        patch.default_editorial_retries = Math.min(5, Math.max(0, Math.round(body.default_editorial_retries)));
      }
      if (typeof body.export_prefer_root_array === 'boolean') {
        patch.export_prefer_root_array = body.export_prefer_root_array;
      }

      const settings = await engineStore.saveSettings(patch);
      searchProviderManager.updateSettings(settings);
      const storage = await engineStore.getStorageInfo();
      const providers = await searchProviderManager.getDashboardItems();

      res.json({ settings, storage, providers });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to save settings.',
      });
    }
  });

  // Pipeline Runs & Execution Controls
  app.get('/api/runs', async (_req: Request, res: Response) => {
    try {
      res.json({ runs: await engineStore.getRuns() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load runs.',
      });
    }
  });

  app.get('/api/runs/:runId', async (req: Request, res: Response) => {
    const run = await engineStore.getRunById(String(req.params.runId || ''));
    if (!run) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }
    res.json({ run });
  });

  app.post('/api/runs/start', async (req: Request, res: Response) => {
    try {
      const existingRuns = await engineStore.getRuns();
      const running = existingRuns.find((r) => r.status === 'running');
      if (running) {
        res.status(409).json({
          error: `Run ${running.run_id} is already in progress. Pause or cancel it first.`,
          active_run_id: running.run_id,
        });
        return;
      }

      const body = req.body as {
        default_model?: unknown;
        stage_models?: Partial<Record<number, unknown>>;
        target_category?: unknown;
        batch_size?: unknown;
        max_retries?: unknown;
        execution_mode?: unknown;
      };

      const settings = engineStore.getSettings();
      const defaultModel =
        typeof body?.default_model === 'string' && body.default_model.trim()
          ? body.default_model.trim().slice(0, 180)
          : settings.default_model;

      const stageModels: Partial<StageModelMap> = {};
      if (body?.stage_models && typeof body.stage_models === 'object') {
        for (const s of [1, 2, 3, 4, 5, 6] as const) {
          const v = body.stage_models[s];
          if (typeof v === 'string' && v.trim()) {
            stageModels[s] = v.trim().slice(0, 180);
          }
        }
      }

      const rawCat =
        typeof body?.target_category === 'string' ? body.target_category : 'Random';
      const target_category: PlayCategory =
        rawCat === 'Random' || isValidCategory(rawCat) ? rawCat : 'Random';

      const batchNum = Number(body?.batch_size);
      const batch_size = Number.isFinite(batchNum)
        ? Math.min(20, Math.max(1, Math.round(batchNum)))
        : settings.default_batch_size;

      const retryNum = Number(body?.max_retries);
      const max_retries = Number.isFinite(retryNum)
        ? Math.min(5, Math.max(0, Math.round(retryNum)))
        : settings.default_editorial_retries;

      const execution_mode: ExecutionMode =
        body?.execution_mode === 'step' ? 'step' : 'full';

      const run = await startPipelineRun({
        default_model: defaultModel,
        stage_models: stageModels,
        target_category,
        batch_size,
        max_retries,
        execution_mode,
      });

      res.status(201).json({ run });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to start pipeline run.',
      });
    }
  });

  app.post('/api/runs/:runId/cancel', async (req: Request, res: Response) => {
    const runId = String(req.params.runId || '');
    const run = await engineStore.getRunById(runId);
    if (!run) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }
    await cancelPipelineRun(runId);
    res.json({ ok: true });
  });

  app.post('/api/runs/:runId/pause', async (req: Request, res: Response) => {
    const runId = String(req.params.runId || '');
    const run = await pausePipelineRun(runId);
    if (!run) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }
    res.json({ run });
  });

  app.post('/api/runs/:runId/resume', async (req: Request, res: Response) => {
    try {
      const runId = String(req.params.runId || '');
      const run = await resumePipelineRun(runId);
      res.json({ run });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to resume run.',
      });
    }
  });

  app.post('/api/runs/:runId/step', async (req: Request, res: Response) => {
    try {
      const runId = String(req.params.runId || '');
      const run = await stepPipelineRun(runId);
      res.json({ run });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to step run.',
      });
    }
  });

  app.post('/api/runs/:runId/stage/:stage', async (req: Request, res: Response) => {
    const runId = String(req.params.runId || '');
    const stage = parseStageParam(String(req.params.stage || ''));
    if (!stage) {
      res.status(400).json({ error: 'Stage must be between 1 and 6.' });
      return;
    }
    try {
      const run = await runSingleStageOnRun(runId, stage);
      res.json({ run });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : `Unable to run stage ${stage}.`,
      });
    }
  });

  app.get('/api/runs/:runId/stream', async (req: Request, res: Response) => {
    const runId = String(req.params.runId || '');
    const current = await engineStore.getRunById(runId);
    if (!current) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    send(current);

    if (current.status !== 'running') {
      res.end();
      return;
    }

    const unsubscribe = subscribeToRun(runId, (updatedRun) => {
      send(updatedRun);
      if (updatedRun.status !== 'running') {
        unsubscribe();
        res.end();
      }
    });

    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // Batch Repeat Scheduler Timer
  app.get('/api/scheduler', (_req: Request, res: Response) => {
    res.json({ scheduler: engineStore.getSchedulerState() });
  });

  app.put('/api/scheduler', async (req: Request, res: Response) => {
    try {
      const body = req.body as {
        enabled?: unknown;
        interval_minutes?: unknown;
        max_batches?: unknown;
        model?: unknown;
        target_category?: unknown;
        batch_size?: unknown;
        max_retries?: unknown;
        reset_counter?: unknown;
      };

      const model =
        typeof body?.model === 'string' && body.model.trim()
          ? body.model.trim().slice(0, 180)
          : undefined;

      const rawCat =
        typeof body?.target_category === 'string' ? body.target_category : undefined;
      const target_category: PlayCategory | undefined =
        rawCat === undefined
          ? undefined
          : rawCat === 'Random' || isValidCategory(rawCat)
            ? rawCat
            : 'Random';

      const scheduler = await updateSchedulerConfig({
        enabled: typeof body?.enabled === 'boolean' ? body.enabled : undefined,
        interval_minutes:
          body?.interval_minutes !== undefined ? Number(body.interval_minutes) : undefined,
        max_batches: body?.max_batches !== undefined ? Number(body.max_batches) : undefined,
        model,
        target_category,
        batch_size: body?.batch_size !== undefined ? Number(body.batch_size) : undefined,
        max_retries: body?.max_retries !== undefined ? Number(body.max_retries) : undefined,
        reset_counter: Boolean(body?.reset_counter),
      });

      res.json({ scheduler });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update scheduler.',
      });
    }
  });

  app.get('/api/scheduler/stream', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    send(engineStore.getSchedulerState());

    const unsubscribe = subscribeToScheduler((state) => {
      send(state);
    });

    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  await initScheduler();

  app.listen(PORT, HOST, () => {
    console.log(`Trivia Engine 2.0 server running on http://${HOST}:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

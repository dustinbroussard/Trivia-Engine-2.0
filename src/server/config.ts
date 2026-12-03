import path from 'path';
import type {
  EngineSettings,
  RuntimeMode,
  SearchProviderId,
  StageModelMap,
  StorageBackendMode,
} from '../shared/types.ts';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const SEARCH_CACHE_SQLITE_PATH = path.join(DATA_DIR, 'search-cache.sqlite');
export const ENGINE_SQLITE_PATH = path.join(DATA_DIR, 'engine.sqlite');

export const DEFAULT_FREE_MODEL = 'openrouter/free';
export const DEFAULT_PROVIDER_PRIORITY: SearchProviderId[] = [
  'free-search-mcp',
  'searxng-mcp',
  'exa-mcp',
  'tavily',
];

function parseBoolEnv(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined || val === '') return fallback;
  return val.trim().toLowerCase() === 'true';
}

function parseIntEnv(val: string | undefined, fallback: number, min: number, max: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function getEnvRuntimeMode(): RuntimeMode {
  const raw = (process.env.APP_RUNTIME_MODE || '').trim().toLowerCase();
  if (raw === 'local') return 'local';
  return 'preview';
}

export function getEnvStorageBackend(): StorageBackendMode {
  const raw = (process.env.STORAGE_BACKEND || 'auto').trim().toLowerCase();
  if (raw === 'sqlite' || raw === 'supabase') return raw;
  return 'auto';
}

export function getDefaultModelFromEnv(): string {
  const raw = (process.env.OPENROUTER_MODEL || '').trim();
  return raw || DEFAULT_FREE_MODEL;
}

export function buildDefaultStageModels(defaultModel: string): StageModelMap {
  return {
    1: defaultModel,
    2: defaultModel,
    3: defaultModel,
    4: defaultModel,
    5: defaultModel,
    6: defaultModel,
  };
}

export function getEnvDefaultSettings(): EngineSettings {
  const defaultModel = getDefaultModelFromEnv();
  const freeModelsOnly = parseBoolEnv(process.env.FREE_MODELS_ONLY, true);
  const allowPaidModels = parseBoolEnv(process.env.ALLOW_PAID_MODELS, false);
  const allowPaidSearch = parseBoolEnv(process.env.ALLOW_PAID_SEARCH, false);

  return {
    runtime_mode: getEnvRuntimeMode(),
    storage_backend: getEnvStorageBackend(),
    default_model: defaultModel,
    stage_models: buildDefaultStageModels(defaultModel),
    free_models_only: allowPaidModels ? freeModelsOnly : true,
    allow_paid_models: allowPaidModels,
    allow_paid_search: allowPaidSearch,
    provider_priority: [...DEFAULT_PROVIDER_PRIORITY],
    provider_enabled: {
      'free-search-mcp': true,
      'searxng-mcp': true,
      'exa-mcp': true,
      tavily: Boolean(getServerSecrets().tavilyApiKey),
    },
    tavily_monthly_budget: parseIntEnv(process.env.TAVILY_MONTHLY_BUDGET, 1000, 1, 100000),
    search_cache_ttl_minutes: parseIntEnv(process.env.SEARCH_CACHE_TTL_MINUTES, 60, 1, 10080),
    page_cache_ttl_hours: parseIntEnv(process.env.PAGE_CACHE_TTL_HOURS, 24, 1, 720),
    max_search_retries: parseIntEnv(process.env.MAX_SEARCH_RETRIES, 2, 0, 5),
    max_model_retries: parseIntEnv(process.env.MAX_MODEL_RETRIES, 2, 0, 5),
    default_batch_size: 10,
    default_editorial_retries: 2,
    export_prefer_root_array: true,
  };
}

export interface ServerSecrets {
  openrouterApiKey: string;
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  freeSearchMcpUrl: string;
  freeSearchMcpToken: string;
  searxngMcpUrl: string;
  exaMcpUrl: string;
  exaApiKey: string;
  tavilyApiKey: string;
  appUrl: string;
}

function cleanSecret(val: string | undefined, placeholder: string): string {
  const trimmed = (val || '').trim();
  if (!trimmed || trimmed === placeholder) return '';
  return trimmed;
}

export function getServerSecrets(): ServerSecrets {
  const appUrlRaw = cleanSecret(process.env.APP_URL, 'MY_APP_URL');
  return {
    openrouterApiKey: cleanSecret(process.env.OPENROUTER_API_KEY, 'MY_OPENROUTER_API_KEY'),
    supabaseUrl: cleanSecret(process.env.SUPABASE_URL, ''),
    supabaseServiceRoleKey: cleanSecret(process.env.SUPABASE_SERVICE_ROLE_KEY, ''),
    freeSearchMcpUrl: cleanSecret(process.env.FREE_SEARCH_MCP_URL, ''),
    freeSearchMcpToken: cleanSecret(process.env.FREE_SEARCH_MCP_TOKEN, ''),
    searxngMcpUrl: cleanSecret(process.env.SEARXNG_MCP_URL, ''),
    exaMcpUrl: cleanSecret(process.env.EXA_MCP_URL, '') || 'https://mcp.exa.ai/mcp',
    exaApiKey: cleanSecret(process.env.EXA_API_KEY, ''),
    tavilyApiKey: cleanSecret(process.env.TAVILY_API_KEY, ''),
    appUrl: appUrlRaw || 'http://localhost:3000',
  };
}

export function getRedactedSecretStatus() {
  const s = getServerSecrets();
  return {
    openrouterApiKey: Boolean(s.openrouterApiKey),
    supabaseUrl: Boolean(s.supabaseUrl),
    supabaseServiceRoleKey: Boolean(s.supabaseServiceRoleKey),
    freeSearchMcpUrl: Boolean(s.freeSearchMcpUrl),
    searxngMcpUrl: Boolean(s.searxngMcpUrl),
    exaMcpUrl: Boolean(s.exaMcpUrl),
    exaApiKey: Boolean(s.exaApiKey),
    tavilyApiKey: Boolean(s.tavilyApiKey),
  };
}

export const OFFICIAL_CATEGORIES = [
  'History',
  'Science',
  'Pop Culture',
  'Art & Music',
  'Sports',
  'Technology',
] as const;

export type OfficialCategory = (typeof OFFICIAL_CATEGORIES)[number];
export type PlayCategory = OfficialCategory | 'Random';
export type Difficulty = 'easy' | 'medium' | 'hard';
export type LedgerMatchResult = 'NOVEL' | 'RELATED' | 'DUPLICATE';
export type ExecutionMode = 'full' | 'step';
export type RuntimeMode = 'preview' | 'local';
export type StorageBackendMode = 'auto' | 'sqlite' | 'supabase';
export type StageNumber = 1 | 2 | 3 | 4 | 5 | 6;
export type StageState = 'pending' | 'running' | 'completed' | 'skipped' | 'failed';

export type SearchProviderId = 'free-search-mcp' | 'searxng-mcp' | 'exa-mcp' | 'tavily';
export type ProviderStatusLabel =
  | 'Connected'
  | 'Unavailable'
  | 'Not Configured'
  | 'Rate Limited'
  | 'Cooldown'
  | 'Error';

export type SourceInspectionStatus =
  | 'discovered'
  | 'opened'
  | 'retrieved'
  | 'supported'
  | 'inaccessible'
  | 'not_inspected';

export interface SearchQuery {
  query: string;
  objective?: string;
  maxResults?: number;
  topic?: 'general' | 'news' | 'science';
  forceRefresh?: boolean;
  stage?: StageNumber;
  preferredProviders?: SearchProviderId[];
}

export interface SearchResult {
  providerId: SearchProviderId;
  query: string;
  title: string;
  url: string;
  canonicalUrl: string;
  domain: string;
  snippet: string;
  publishedAt?: string;
  retrievedAt: string;
  relevanceScore?: number;
  cached?: boolean;
}

export interface SearchResponse {
  providerId: SearchProviderId;
  query: string;
  results: SearchResult[];
  cached: boolean;
  retrievedAt: string;
  warnings?: string[];
}

export interface FetchedPage {
  url: string;
  canonicalUrl: string;
  title: string;
  publisher?: string;
  retrievedText: string;
  publishedAt?: string;
  retrievedAt: string;
  httpStatus: number;
  contentHash: string;
  providerUsed: string;
  extractionStatus: SourceInspectionStatus;
  passageLocations?: string[];
  cached?: boolean;
  error?: string;
}

export interface DeduplicatedSource {
  canonicalUrl: string;
  url: string;
  domain: string;
  title: string;
  snippet: string;
  publishedAt?: string;
  retrievedAt: string;
  contentHash?: string;
  providers: SearchProviderId[];
  independentGroupCount: number;
  relevanceScore?: number;
}

export interface ProviderHealth {
  providerId: SearchProviderId;
  status: ProviderStatusLabel;
  message: string;
  checkedAt: string;
  latencyMs?: number;
  discoveredTools?: string[];
}

export interface ProviderUsage {
  providerId: SearchProviderId;
  requestsThisRun: number;
  requestsToday: number;
  requestsThisMonth: number;
  cacheHits: number;
  errors: number;
  rateLimits: number;
  creditsUsedThisMonth: number;
  monthlyBudget?: number;
  remainingFreeCredits?: number;
  lastSuccessAt?: string;
  lastError?: string;
  lastErrorAt?: string;
  cooldownUntil?: string;
  circuitOpenUntil?: string;
}

export interface ProviderDashboardItem {
  id: SearchProviderId;
  name: string;
  type: 'mcp' | 'rest';
  enabled: boolean;
  localOnly: boolean;
  configured: boolean;
  priority: number;
  endpointSummary: string;
  health: ProviderHealth;
  usage: ProviderUsage;
  setupInstructions: string[];
}

export interface OpenRouterModelInfo {
  id: string;
  name: string;
  context_length: number;
  is_free: boolean;
  supports_tools: boolean;
  supports_structured_outputs: boolean;
  prompt_price: string;
  completion_price: string;
  supported_parameters: string[];
}

export interface ModelRequestRecord {
  id: string;
  created_at: string;
  run_id?: string;
  stage?: StageNumber;
  model: string;
  is_free: boolean;
  interaction_method: 'native_tools' | 'structured_json' | 'direct_json';
  status: 'success' | 'rate_limited' | 'error' | 'blocked_paid';
  latency_ms: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  error?: string;
}

export type StageModelMap = Record<StageNumber, string>;

export interface SourceLead {
  title: string;
  publisher: string;
  url: string;
  source_type: string;
  relevance: string;
}

export interface DiscoveryCandidate {
  discovery_id: string;
  category: OfficialCategory;
  subcategory: string;
  title: string;
  discovery_statement: string;
  why_interesting: string;
  potential_trivia_angle: string;
  factual_assertions: string[];
  source_leads: SourceLead[];
  known_uncertainties: string[];
  ledger_match: LedgerMatchResult;
  related_fact_ids?: string[];
  discovery_priority?: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface EvidenceItem {
  title: string;
  publisher: string;
  url: string;
  source_type: string;
  directly_inspected: boolean;
  inspection_status?: SourceInspectionStatus;
  content_hash?: string;
  providers?: string[];
  specific_support: string;
}

export interface AcceptedDiscovery {
  discovery_id: string;
  category: OfficialCategory;
  subcategory: string;
  approved_factual_statement: string;
  verified_claims?: string[];
  evidence: EvidenceItem[];
  verification_basis: string;
  question_angle: string;
  ledger_match?: LedgerMatchResult;
  related_fact_ids?: string[];
}

export interface DraftQuestion {
  draft_id: string;
  discovery_id: string;
  category: OfficialCategory;
  subcategory: string;
  difficulty: Difficulty;
  question: string;
  choices: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
  tags: string[];
  approved_factual_statement: string;
  source_refs: string[];
}

export interface EditedQuestion extends DraftQuestion {
  editorial_status: 'PASS';
}

export interface QuestionPresentation {
  questionStyled: string;
  explanationStyled: string;
  hostLeadIn: string;
  wrongAnswerQuips: [string, string, string];
}

export interface StyledQuestion extends DraftQuestion {
  presentation: QuestionPresentation;
  styling_notes?: {
    voice: string;
    humor_used: boolean;
    humor_description: string;
  };
}

export interface PublicGameQuestion {
  id: string;
  category: OfficialCategory;
  subcategory: string;
  difficulty: Difficulty;
  question: string;
  choices: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
  tags: string[];
  status: 'verified';
  sourceType: 'Curated Verified Fact';
  presentation: QuestionPresentation;
}

export interface FactLedgerEntry {
  id: string;
  fact_statement: string;
  category: OfficialCategory;
  subcategory: string;
  subject_entities: string[];
  question_id: string;
  discovery_id: string;
  source_refs: string[];
  approved_at: string;
}

export interface QuestionProvenance {
  question_id: string;
  run_id: string;
  discovery_id: string;
  approved_factual_statement: string;
  verified_claims: string[];
  evidence: EvidenceItem[];
  verification_basis: string;
  styling_notes?: {
    voice: string;
    humor_used: boolean;
    humor_description: string;
  };
  approved_at: string;
}

export interface PipelineRunConfig {
  default_model: string;
  stage_models: StageModelMap;
  target_category: PlayCategory;
  batch_size: number;
  max_retries: number;
  execution_mode: ExecutionMode;
  free_models_only: boolean;
}

export interface InternalRunSummary {
  discovered_count: number;
  accepted_count: number;
  drafted_count: number;
  editorial_passed_count: number;
  editorial_retries: number;
  styled_count: number;
  approved_count: number;
  discarded_stage2: number;
  rejected_stage4: number;
  rejected_stage6: number;
  humor_removed_stage6: number;
  duplicate_blocked_stage6: number;
}

export interface InternalRejectionRecord {
  stage: StageNumber;
  item_id: string;
  summary: string;
  reason: string;
}

export interface RunProviderActivity {
  searches_executed: number;
  pages_fetched: number;
  cache_hits: number;
  providers_used: SearchProviderId[];
  model_calls: number;
}

export interface StageRunActivity {
  elapsed_ms: number;
  searches_executed: number;
  pages_fetched: number;
  cache_hits: number;
  model_calls: number;
  providers_used: SearchProviderId[];
}

export interface StageModelTelemetry {
  models: string[];
  requests: number;
  total_latency_ms: number;
  average_latency_ms: number;
  errors: number;
  retries: number;
  interaction_methods: Array<ModelRequestRecord['interaction_method']>;
}

export interface PipelineRun {
  run_id: string;
  created_at: string;
  completed_at?: string;
  status: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  runtime_mode: RuntimeMode;
  storage_backend: 'sqlite' | 'supabase';
  config: PipelineRunConfig;
  prompt_versions: Record<StageNumber, { version: number; hash: string }>;
  provider_activity: RunProviderActivity;
  stage_activity?: Partial<Record<StageNumber, StageRunActivity>>;
  current_stage: StageNumber;
  stage_status: Record<StageNumber, StageState>;
  stage_outputs: {
    discoveries: DiscoveryCandidate[];
    accepted_discoveries: AcceptedDiscovery[];
    draft_questions: DraftQuestion[];
    edited_questions: EditedQuestion[];
    styled_questions: StyledQuestion[];
    approved_questions: PublicGameQuestion[];
    fact_ledger_entries: FactLedgerEntry[];
  };
  internal_summary: InternalRunSummary;
  internal_rejections: InternalRejectionRecord[];
  error?: string;
}

export interface LedgerDuplicateCheckResult {
  classification: LedgerMatchResult;
  similarity: number;
  matched_entries: Array<{
    entry: FactLedgerEntry;
    similarity: number;
    reason: string;
  }>;
}

export interface StagePromptVersion {
  version: number;
  hash: string;
  content: string;
  updated_at: string;
  note?: string;
}

export interface StagePromptRecord {
  stage: StageNumber;
  filename: string;
  title: string;
  content: string;
  version: number;
  hash: string;
  updated_at: string;
  history: StagePromptVersion[];
}

export interface EngineSettings {
  runtime_mode: RuntimeMode;
  storage_backend: StorageBackendMode;
  default_model: string;
  stage_models: StageModelMap;
  free_models_only: boolean;
  allow_paid_models: boolean;
  allow_paid_search: boolean;
  provider_priority: SearchProviderId[];
  provider_enabled: Record<SearchProviderId, boolean>;
  tavily_monthly_budget: number;
  search_cache_ttl_minutes: number;
  page_cache_ttl_hours: number;
  max_search_retries: number;
  max_model_retries: number;
  default_batch_size: number;
  default_editorial_retries: number;
  export_prefer_root_array: boolean;
}

export interface SearchCacheStats {
  sqlitePath: string;
  searchEntries: number;
  activeSearchEntries: number;
  pageEntries: number;
  activePageEntries: number;
  totalSizeBytes: number;
}

export interface ActiveStorageInfo {
  configuredMode: StorageBackendMode;
  activeBackend: 'sqlite' | 'supabase';
  supabaseConfigured: boolean;
  supabaseReady: boolean;
  supabaseNote?: string;
  sqlitePath: string;
  searchCacheSqlitePath: string;
}

export interface SchedulerState {
  enabled: boolean;
  interval_minutes: number;
  max_batches: number;
  batches_completed: number;
  model: string;
  target_category: PlayCategory;
  batch_size: number;
  max_retries: number;
  next_run_at: string | null;
  last_run_id: string | null;
  last_error: string | null;
}

export interface DashboardOverview {
  categories: readonly OfficialCategory[];
  questionCount: number;
  ledgerCount: number;
  runCount: number;
  activeRunId: string | null;
  activeRun: PipelineRun | null;
  totals: {
    discoveries: number;
    acceptedDiscoveries: number;
    draftQuestions: number;
    editedQuestions: number;
    styledQuestions: number;
    approvedQuestions: number;
    ledgerFacts: number;
  };
  categoryCounts: Record<OfficialCategory, number>;
  difficultyCounts: Record<Difficulty, number>;
  storage: ActiveStorageInfo;
  cacheStats: SearchCacheStats;
  providers: ProviderDashboardItem[];
  stageModelTelemetry: Partial<Record<StageNumber, StageModelTelemetry>>;
  settings: EngineSettings;
  secretsConfigured: {
    openrouterApiKey: boolean;
    supabaseUrl: boolean;
    supabaseServiceRoleKey: boolean;
    freeSearchMcpUrl: boolean;
    searxngMcpUrl: boolean;
    exaMcpUrl: boolean;
    exaApiKey: boolean;
    tavilyApiKey: boolean;
  };
}

import type { z } from 'zod';
import type {
  EngineSettings,
  OpenRouterModelInfo,
  SearchProviderId,
  StageNumber,
} from '../shared/types.ts';
import { DEFAULT_FREE_MODEL, getServerSecrets } from './config.ts';
import { searchProviderManager } from './providers/SearchProviderManager.ts';
import { wrapUntrustedWebText } from './security.ts';
import { engineStore, evaluateFactAgainstLedger } from './storage/index.ts';

interface OpenRouterApiModelRaw {
  id?: string;
  name?: string;
  context_length?: number;
  pricing?: {
    prompt?: string | number;
    completion?: string | number;
  };
  supported_parameters?: string[];
}

interface OpenRouterMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

export interface StageResearchMetrics {
  searchesExecuted: number;
  pagesFetched: number;
  cacheHits: number;
  providersUsed: SearchProviderId[];
  modelCalls: number;
}

let cachedCatalog: OpenRouterModelInfo[] = [];
let catalogFetchedAt = 0;
const CATALOG_TTL_MS = 5 * 60 * 1000;

function parsePriceValue(raw: string | number | undefined): number {
  if (raw === undefined || raw === null || raw === '') return -1;
  const num = Number(raw);
  return Number.isFinite(num) ? num : -1;
}

export function isExplicitFreeModel(modelId: string, info?: OpenRouterModelInfo): boolean {
  const clean = modelId.trim();
  if (clean === DEFAULT_FREE_MODEL || clean.endsWith(':free')) {
    return true;
  }
  if (info) {
    return info.is_free;
  }
  return false;
}

export async function fetchOpenRouterModels(
  forceRefresh = false,
): Promise<OpenRouterModelInfo[]> {
  if (!forceRefresh && cachedCatalog.length > 0 && Date.now() - catalogFetchedAt < CATALOG_TTL_MS) {
    return cachedCatalog;
  }

  const secrets = getServerSecrets();
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (secrets.openrouterApiKey) {
    headers.Authorization = `Bearer ${secrets.openrouterApiKey}`;
  }

  const [allRes, toolsRes] = await Promise.allSettled([
    fetch('https://openrouter.ai/api/v1/models', {
      headers,
      signal: AbortSignal.timeout(15_000),
    }),
    fetch('https://openrouter.ai/api/v1/models?supported_parameters=tools', {
      headers,
      signal: AbortSignal.timeout(15_000),
    }),
  ]);

  const toolCapableIds = new Set<string>();
  if (toolsRes.status === 'fulfilled' && toolsRes.value.ok) {
    const toolsJson = (await toolsRes.value.json()) as { data?: OpenRouterApiModelRaw[] };
    for (const item of toolsJson.data ?? []) {
      if (typeof item.id === 'string') toolCapableIds.add(item.id);
    }
  }

  let rawModels: OpenRouterApiModelRaw[] = [];
  if (allRes.status === 'fulfilled' && allRes.value.ok) {
    const allJson = (await allRes.value.json()) as { data?: OpenRouterApiModelRaw[] };
    rawModels = Array.isArray(allJson.data) ? allJson.data : [];
  } else if (toolsRes.status === 'fulfilled' && toolsRes.value.ok) {
    const toolsJson = (await toolsRes.value.json()) as { data?: OpenRouterApiModelRaw[] };
    rawModels = Array.isArray(toolsJson.data) ? toolsJson.data : [];
  } else {
    throw new Error('Failed to fetch OpenRouter model catalog.');
  }

  const mapped: OpenRouterModelInfo[] = [];
  const seen = new Set<string>();

  for (const m of rawModels) {
    const id = typeof m.id === 'string' ? m.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const promptPriceNum = parsePriceValue(m.pricing?.prompt);
    const completionPriceNum = parsePriceValue(m.pricing?.completion);
    const isZeroCost = promptPriceNum === 0 && completionPriceNum === 0;
    const isFree = id === DEFAULT_FREE_MODEL || id.endsWith(':free') || isZeroCost;

    const params = Array.isArray(m.supported_parameters)
      ? m.supported_parameters.map(String)
      : [];
    const supportsTools = toolCapableIds.has(id) || params.includes('tools');
    const supportsStructuredOutputs =
      params.includes('structured_outputs') || params.includes('response_format');

    mapped.push({
      id,
      name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id,
      context_length: typeof m.context_length === 'number' ? m.context_length : 0,
      is_free: isFree,
      supports_tools: supportsTools,
      supports_structured_outputs: supportsStructuredOutputs,
      prompt_price: String(m.pricing?.prompt ?? '0'),
      completion_price: String(m.pricing?.completion ?? '0'),
      supported_parameters: params,
    });
  }

  if (!seen.has(DEFAULT_FREE_MODEL)) {
    mapped.unshift({
      id: DEFAULT_FREE_MODEL,
      name: 'Free Models Router',
      context_length: 200000,
      is_free: true,
      supports_tools: true,
      supports_structured_outputs: true,
      prompt_price: '0',
      completion_price: '0',
      supported_parameters: ['tools', 'response_format', 'structured_outputs'],
    });
  }

  mapped.sort((a, b) => {
    if (a.id === DEFAULT_FREE_MODEL) return -1;
    if (b.id === DEFAULT_FREE_MODEL) return 1;
    if (a.is_free !== b.is_free) return a.is_free ? -1 : 1;
    if (a.supports_tools !== b.supports_tools) return a.supports_tools ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  cachedCatalog = mapped;
  catalogFetchedAt = Date.now();
  return mapped;
}

export async function assertModelAllowed(
  modelId: string,
  settings: EngineSettings,
  context?: { runId?: string; stage?: StageNumber },
): Promise<OpenRouterModelInfo | undefined> {
  const cleanId = modelId.trim() || DEFAULT_FREE_MODEL;
  let info: OpenRouterModelInfo | undefined;
  try {
    const catalog = await fetchOpenRouterModels(false);
    info = catalog.find((m) => m.id === cleanId);
  } catch {
    // Allow explicit :free or openrouter/free even if catalog endpoint temporarily throttled
  }

  const freeOnlyActive = settings.free_models_only || !settings.allow_paid_models;
  const isFree = isExplicitFreeModel(cleanId, info);

  if (freeOnlyActive && !isFree) {
    const reason = info
      ? `Paid OpenRouter model "${cleanId}" blocked: FREE_MODELS_ONLY strict mode is enabled (no automatic paid fallback).`
      : `Model "${cleanId}" could not be verified as zero-cost while FREE_MODELS_ONLY strict mode is enabled. Choose openrouter/free or a :free model.`;

    engineStore.recordModelRequest({
      run_id: context?.runId,
      stage: context?.stage,
      model: cleanId,
      is_free: false,
      interaction_method: 'direct_json',
      status: 'blocked_paid',
      latency_ms: 0,
      error: reason,
    });
    throw new Error(reason);
  }

  return info;
}

function extractBalancedJson(raw: string): string {
  const stripped = raw
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const firstObj = stripped.indexOf('{');
  const firstArr = stripped.indexOf('[');
  let start = -1;
  let openChar = '{';
  let closeChar = '}';

  if (firstObj !== -1 && (firstArr === -1 || firstObj < firstArr)) {
    start = firstObj;
    openChar = '{';
    closeChar = '}';
  } else if (firstArr !== -1) {
    start = firstArr;
    openChar = '[';
    closeChar = ']';
  }
  if (start === -1) return stripped;

  let depth = 0;
  let inString = false;
  let escapeNext = false;

  for (let i = start; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === '\\') {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return stripped.slice(start, i + 1);
      }
    }
  }

  return stripped.slice(start);
}

function parseJsonSafe(raw: string): unknown {
  const cleaned = extractBalancedJson(raw);
  return JSON.parse(cleaned);
}

const RESEARCH_TOOLS_SPEC = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search public web sources across free search providers. Use specific factual queries.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Specific search query string' },
          objective: { type: 'string', description: 'What factual detail you are verifying' },
          maxResults: { type: 'number', description: 'Maximum results (1-8)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_source',
      description:
        'Retrieve and inspect the readable text of a specific public webpage URL directly.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Full https:// or http:// URL to inspect' },
          forceRefresh: { type: 'boolean', description: 'Bypass cache to inspect fresh source' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_ledger',
      description:
        'Check whether a candidate factual claim already exists in the Persistent Fact-Usage Ledger.',
      parameters: {
        type: 'object',
        properties: {
          fact_statement: { type: 'string', description: 'Plain single-sentence factual proposition' },
          subject_entities: {
            type: 'array',
            items: { type: 'string' },
            description: 'Key proper nouns or subjects',
          },
        },
        required: ['fact_statement'],
      },
    },
  },
];

async function executeResearchAction(
  name: string,
  args: Record<string, unknown>,
  stage: StageNumber,
  metrics: StageResearchMetrics,
): Promise<string> {
  if (name === 'web_search') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) {
      return JSON.stringify({ error: 'Search query cannot be empty.' });
    }
    const objective =
      typeof args.objective === 'string' && args.objective.trim()
        ? args.objective.trim()
        : query;
    const maxResults =
      typeof args.maxResults === 'number'
        ? Math.min(8, Math.max(1, Math.round(args.maxResults)))
        : 5;

    try {
      const result = await searchProviderManager.searchForStage(stage, {
        query,
        objective,
        maxResults,
        stage,
      });
      metrics.searchesExecuted += 1;
      metrics.cacheHits += result.cacheHits;
      for (const pid of result.providersUsed) {
        if (!metrics.providersUsed.includes(pid)) metrics.providersUsed.push(pid);
      }
      const compactSources = result.sources.slice(0, maxResults).map((s) => ({
        title: s.title,
        url: s.url,
        domain: s.domain,
        publishedAt: s.publishedAt,
        providers: s.providers,
        independentGroupCount: s.independentGroupCount,
        snippet: s.snippet,
      }));
      return wrapUntrustedWebText(
        `SEARCH: ${query}`,
        JSON.stringify(
          {
            query,
            providersUsed: result.providersUsed,
            sources: compactSources,
            errors: result.errors,
          },
          null,
          2,
        ),
      );
    } catch (err) {
      return JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (name === 'fetch_source') {
    const url = typeof args.url === 'string' ? args.url.trim() : '';
    if (!url) {
      return JSON.stringify({ error: 'URL is required.' });
    }
    try {
      const page = await searchProviderManager.fetchPage(url, {
        forceRefresh: Boolean(args.forceRefresh) || stage === 6,
      });
      metrics.pagesFetched += 1;
      if (page.cached) metrics.cacheHits += 1;
      return wrapUntrustedWebText(
        page.canonicalUrl || url,
        JSON.stringify(
          {
            url: page.canonicalUrl || page.url,
            title: page.title,
            publisher: page.publisher,
            publishedAt: page.publishedAt,
            httpStatus: page.httpStatus,
            extractionStatus: page.extractionStatus,
            contentHash: page.contentHash,
            passageLocations: page.passageLocations,
            error: page.error,
            retrievedText: page.retrievedText.slice(0, 8000),
          },
          null,
          2,
        ),
      );
    } catch (err) {
      return JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (name === 'check_ledger') {
    const statement = typeof args.fact_statement === 'string' ? args.fact_statement.trim() : '';
    const entities = Array.isArray(args.subject_entities)
      ? args.subject_entities.map(String).filter(Boolean)
      : [];
    const ledger = await engineStore.getLedger();
    const match = evaluateFactAgainstLedger(statement, ledger, entities);
    return JSON.stringify(
      {
        classification: match.classification,
        similarity: match.similarity,
        matched_entries: match.matched_entries.map((m) => ({
          id: m.entry.id,
          fact_statement: m.entry.fact_statement,
          similarity: m.similarity,
          reason: m.reason,
        })),
      },
      null,
      2,
    );
  }

  return JSON.stringify({ error: `Unsupported tool "${name}".` });
}

async function callOpenRouterRaw(params: {
  runId?: string;
  stage: StageNumber;
  model: string;
  isFree: boolean;
  interactionMethod: 'native_tools' | 'structured_json' | 'direct_json';
  messages: OpenRouterMessage[];
  tools?: typeof RESEARCH_TOOLS_SPEC;
  maxRetries: number;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}): Promise<{
  message: OpenRouterMessage;
  promptTokens?: number;
  completionTokens?: number;
}> {
  const secrets = getServerSecrets();
  if (!secrets.openrouterApiKey) {
    throw new Error('OPENROUTER_API_KEY is missing. Set it in .env or AI Studio Secrets.');
  }

  let lastError: unknown;
  for (let attempt = 0; attempt <= params.maxRetries; attempt += 1) {
    const startedAt = Date.now();
    try {
      const body: Record<string, unknown> = {
        model: params.model,
        messages: params.messages,
        temperature: params.temperature ?? 0.35,
        max_tokens: params.maxTokens ?? 4096,
      };
      if (params.tools && params.tools.length > 0) {
        body.tools = params.tools;
        body.tool_choice = 'auto';
      } else {
        body.response_format = { type: 'json_object' };
      }

      const combinedSignal = params.signal
        ? AbortSignal.any([params.signal, AbortSignal.timeout(75_000)])
        : AbortSignal.timeout(75_000);

      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secrets.openrouterApiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': secrets.appUrl,
          'X-Title': 'Trivia Engine 2.0',
        },
        body: JSON.stringify(body),
        signal: combinedSignal,
      });

      const latencyMs = Date.now() - startedAt;

      if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        const waitSec = retryAfter && !Number.isNaN(Number(retryAfter)) ? Number(retryAfter) : 10;
        const msg = `OpenRouter HTTP 429 rate limit on "${params.model}". Retry-After: ${waitSec}s.`;
        engineStore.recordModelRequest({
          run_id: params.runId,
          stage: params.stage,
          model: params.model,
          is_free: params.isFree,
          interaction_method: params.interactionMethod,
          status: 'rate_limited',
          latency_ms: latencyMs,
          error: msg,
        });
        if (attempt >= params.maxRetries) {
          throw new Error(msg);
        }
        await new Promise((r) => setTimeout(r, Math.min(20_000, waitSec * 1000)));
        continue;
      }

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const msg = `OpenRouter error (${response.status}) on "${params.model}": ${text.slice(0, 320)}`;
        engineStore.recordModelRequest({
          run_id: params.runId,
          stage: params.stage,
          model: params.model,
          is_free: params.isFree,
          interaction_method: params.interactionMethod,
          status: 'error',
          latency_ms: latencyMs,
          error: msg,
        });
        throw new Error(msg);
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: OpenRouterMessage }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const message = payload.choices?.[0]?.message;
      if (!message) {
        throw new Error(`OpenRouter model "${params.model}" returned an empty choice.`);
      }

      engineStore.recordModelRequest({
        run_id: params.runId,
        stage: params.stage,
        model: params.model,
        is_free: params.isFree,
        interaction_method: params.interactionMethod,
        status: 'success',
        latency_ms: latencyMs,
        prompt_tokens: payload.usage?.prompt_tokens,
        completion_tokens: payload.usage?.completion_tokens,
      });

      return {
        message,
        promptTokens: payload.usage?.prompt_tokens,
        completionTokens: payload.usage?.completion_tokens,
      };
    } catch (err) {
      lastError = err;
      if (params.signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      // Do not retry non-transient tool/auth errors
      if (
        msg.includes('(400)') ||
        msg.includes('(401)') ||
        msg.includes('(402)') ||
        msg.includes('(404)') ||
        msg.includes('OPENROUTER_API_KEY')
      ) {
        throw err;
      }
      if (attempt >= params.maxRetries) throw err;
      const delay = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400);
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function runOpenRouterStage<T>(params: {
  runId?: string;
  stage: StageNumber;
  model: string;
  settings: EngineSettings;
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  enableResearchTools?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}): Promise<{
  data: T;
  metrics: StageResearchMetrics;
  interactionMethod: 'native_tools' | 'structured_json' | 'direct_json';
}> {
  const modelId = params.model.trim() || params.settings.default_model || DEFAULT_FREE_MODEL;
  const catalogInfo = await assertModelAllowed(modelId, params.settings, {
    runId: params.runId,
    stage: params.stage,
  });
  const isFree = isExplicitFreeModel(modelId, catalogInfo);

  const metrics: StageResearchMetrics = {
    searchesExecuted: 0,
    pagesFetched: 0,
    cacheHits: 0,
    providersUsed: [],
    modelCalls: 0,
  };

  const supportsTools = Boolean(
    params.enableResearchTools &&
      (catalogInfo?.supports_tools || modelId === DEFAULT_FREE_MODEL),
  );

  // Method A: Native Tool Calling when supported
  if (supportsTools) {
    try {
      const messages: OpenRouterMessage[] = [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ];

      for (let round = 0; round < 5; round += 1) {
        if (params.signal?.aborted) throw new Error('Pipeline run cancelled.');

        const res = await callOpenRouterRaw({
          runId: params.runId,
          stage: params.stage,
          model: modelId,
          isFree,
          interactionMethod: 'native_tools',
          messages,
          tools: RESEARCH_TOOLS_SPEC,
          maxRetries: params.settings.max_model_retries,
          temperature: params.temperature,
          maxTokens: params.maxTokens,
          signal: params.signal,
        });
        metrics.modelCalls += 1;

        const assistantMsg = res.message;
        messages.push(assistantMsg);

        if (assistantMsg.tool_calls && assistantMsg.tool_calls.length > 0 && round < 4) {
          for (const tc of assistantMsg.tool_calls) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
            const toolResult = await executeResearchAction(
              tc.function.name,
              parsedArgs,
              params.stage,
              metrics,
            );
            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.function.name,
              content: toolResult,
            });
          }
          continue;
        }

        const contentStr = assistantMsg.content ?? '';
        const parsed = parseJsonSafe(contentStr);
        const validated = params.schema.parse(parsed);
        return { data: validated, metrics, interactionMethod: 'native_tools' };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Fall back to Method B if endpoint rejects native tool calling; rethrow auth/paid blocks/cancellations
      if (
        params.signal?.aborted ||
        msg.includes('blocked') ||
        msg.includes('OPENROUTER_API_KEY')
      ) {
        throw err;
      }
    }
  }

  // Method B (Structured JSON Research Loop) or Direct JSON (Stages 3, 4, 5)
  if (params.enableResearchTools) {
    const protocolAddendum = `\n\n## Structured Research Protocol\nBecause native tool calling is not active on this call, you may request server-side web research before your final JSON answer.\n- To request searches or webpage inspections, reply with ONLY:\n  {"action":"research","requests":[{"type":"web_search","query":"...","objective":"..."},{"type":"fetch_source","url":"https://..."},{"type":"check_ledger","fact_statement":"...","subject_entities":["..."]}]}\n- Once you have inspected sufficient evidence (or when ready immediately), reply with ONLY:\n  {"action":"final","data": <YOUR_REQUIRED_OUTPUT_JSON> }\nOr return the required output JSON object directly.`;

    const messages: OpenRouterMessage[] = [
      { role: 'system', content: `${params.systemPrompt}${protocolAddendum}` },
      { role: 'user', content: params.userPrompt },
    ];

    for (let round = 0; round < 5; round += 1) {
      if (params.signal?.aborted) throw new Error('Pipeline run cancelled.');

      const res = await callOpenRouterRaw({
        runId: params.runId,
        stage: params.stage,
        model: modelId,
        isFree,
        interactionMethod: 'structured_json',
        messages,
        maxRetries: params.settings.max_model_retries,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        signal: params.signal,
      });
      metrics.modelCalls += 1;

      const contentStr = res.message.content ?? '';
      messages.push({ role: 'assistant', content: contentStr });

      let parsed: Record<string, unknown>;
      try {
        parsed = parseJsonSafe(contentStr) as Record<string, unknown>;
      } catch {
        messages.push({
          role: 'user',
          content:
            'Your previous response was not valid JSON. Return ONLY valid JSON matching either {"action":"research",...} or {"action":"final","data":...}.',
        });
        continue;
      }

      if (
        parsed &&
        parsed.action === 'research' &&
        Array.isArray(parsed.requests) &&
        round < 4
      ) {
        const resultsText: string[] = [];
        for (const reqItem of parsed.requests.slice(0, 6)) {
          if (!reqItem || typeof reqItem !== 'object') continue;
          const r = reqItem as Record<string, unknown>;
          const type = String(r.type || 'web_search');
          const out = await executeResearchAction(type, r, params.stage, metrics);
          resultsText.push(out);
        }
        messages.push({
          role: 'user',
          content: `Here are the server-executed research results:\n\n${resultsText.join('\n\n')}\n\nContinue inspecting if needed or emit {"action":"final","data":...}.`,
        });
        continue;
      }

      const candidateData =
        parsed && parsed.action === 'final' && parsed.data !== undefined ? parsed.data : parsed;

      const checked = params.schema.safeParse(candidateData);
      if (checked.success) {
        return { data: checked.data, metrics, interactionMethod: 'structured_json' };
      }

      if (round < 4) {
        messages.push({
          role: 'user',
          content: `JSON schema validation failed: ${checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}. Fix the structure and return valid JSON.`,
        });
        continue;
      }

      throw new Error(
        `Stage ${params.stage} output failed schema validation: ${checked.error.issues.map((i) => i.message).join('; ')}`,
      );
    }

    throw new Error(`Stage ${params.stage} exceeded research turn limit without final JSON.`);
  }

  // Direct JSON mode (Stages 3, 4, 5)
  const messages: OpenRouterMessage[] = [
    { role: 'system', content: params.systemPrompt },
    { role: 'user', content: params.userPrompt },
  ];

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (params.signal?.aborted) throw new Error('Pipeline run cancelled.');

    const res = await callOpenRouterRaw({
      runId: params.runId,
      stage: params.stage,
      model: modelId,
      isFree,
      interactionMethod: 'direct_json',
      messages,
      maxRetries: params.settings.max_model_retries,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      signal: params.signal,
    });
    metrics.modelCalls += 1;

    const rawText = res.message.content ?? '';
    try {
      const parsed = parseJsonSafe(rawText);
      const checked = params.schema.safeParse(parsed);
      if (checked.success) {
        return { data: checked.data, metrics, interactionMethod: 'direct_json' };
      }
      if (attempt === 0) {
        messages.push({ role: 'assistant', content: rawText });
        messages.push({
          role: 'user',
          content: `Schema validation failed: ${checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}. Return corrected JSON only.`,
        });
        continue;
      }
      throw new Error(
        `Stage ${params.stage} schema error: ${checked.error.issues.map((i) => i.message).join('; ')}`,
      );
    } catch (err) {
      if (attempt === 0) {
        messages.push({ role: 'assistant', content: rawText });
        messages.push({
          role: 'user',
          content: 'Your previous response was not valid JSON. Output strictly valid JSON matching the required schema.',
        });
        continue;
      }
      throw err;
    }
  }

  throw new Error(`Stage ${params.stage} failed to produce valid JSON.`);
}

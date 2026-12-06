import { z } from 'zod';
import {
  OFFICIAL_CATEGORIES,
  type AcceptedDiscovery,
  type DiscoveryCandidate,
  type DraftQuestion,
  type EditedQuestion,
  type FactLedgerEntry,
  type InternalRejectionRecord,
  type OfficialCategory,
  type PipelineRun,
  type PlayCategory,
  type StyledQuestion,
} from '../shared/types.ts';
import { runOpenRouterStage, type StageResearchMetrics } from './openrouter.ts';
import { getPrompt } from './promptsManager.ts';
import { searchProviderManager } from './providers/SearchProviderManager.ts';
import { canonicalizeUrl, sanitizeHttpUrl, wrapUntrustedWebText } from './security.ts';
import {
  cleanStage2Evidence,
  finalRetrievalStatus,
  hasIndependentRetrievedEvidence,
  type RetrievedEvidenceMetadata,
  stage6MatchesVerifiedContent,
} from './verification.ts';
import {
  type CommitCandidateInput,
  engineStore,
  evaluateFactAgainstLedger,
  normalizeCategory,
  normalizeDifficulty,
  normalizeFactText,
  normalizePresentation,
} from './storage/index.ts';

function mergeMetrics(run: PipelineRun, stage: PipelineRun['current_stage'], m: StageResearchMetrics): void {
  run.provider_activity.searches_executed += m.searchesExecuted;
  run.provider_activity.pages_fetched += m.pagesFetched;
  run.provider_activity.cache_hits += m.cacheHits;
  run.provider_activity.model_calls += m.modelCalls;
  const stageActivity = ensureStageActivity(run, stage);
  stageActivity.searches_executed += m.searchesExecuted;
  stageActivity.pages_fetched += m.pagesFetched;
  stageActivity.cache_hits += m.cacheHits;
  stageActivity.model_calls += m.modelCalls;
  for (const pid of m.providersUsed) {
    if (!run.provider_activity.providers_used.includes(pid)) {
      run.provider_activity.providers_used.push(pid);
    }
    if (!stageActivity.providers_used.includes(pid)) stageActivity.providers_used.push(pid);
  }
}

function ensureStageActivity(run: PipelineRun, stage: PipelineRun['current_stage']) {
  run.stage_activity ??= {};
  run.stage_activity[stage] ??= {
    elapsed_ms: 0,
    searches_executed: 0,
    pages_fetched: 0,
    cache_hits: 0,
    model_calls: 0,
    providers_used: [],
  };
  return run.stage_activity[stage]!;
}

function summarizeLedgerForPrompt(ledger: FactLedgerEntry[], targetCategory: PlayCategory): string {
  const relevant =
    targetCategory === 'Random'
      ? ledger.slice(0, 60)
      : [
          ...ledger.filter((e) => e.category === targetCategory).slice(0, 45),
          ...ledger.filter((e) => e.category !== targetCategory).slice(0, 15),
        ];

  if (relevant.length === 0) {
    return 'Persistent Fact-Usage Ledger is currently empty.';
  }
  return relevant
    .map(
      (e) =>
        `- [${e.id}] (${e.category} / ${e.subcategory}) ${e.fact_statement}${
          e.subject_entities.length ? ` | Entities: ${e.subject_entities.join(', ')}` : ''
        }`,
    )
    .join('\n');
}

// ---------- Stage 1 Schema ----------
const Stage1OutputSchema = z.object({
  discoveries: z.array(
    z.object({
      discovery_id: z.string().min(1).optional(),
      category: z.string().min(1),
      subcategory: z.string().min(1).default('General'),
      title: z.string().min(2),
      discovery_statement: z.string().min(10),
      why_interesting: z.string().min(4).default('Memorable specific factual detail.'),
      potential_trivia_angle: z.string().min(4).default('Test the core verified fact.'),
      factual_assertions: z.array(z.string().min(3)).min(1),
      source_leads: z
        .array(
          z.object({
            title: z.string().default('Source'),
            publisher: z.string().default('Web Source'),
            url: z.string().min(4),
            source_type: z.string().default('Secondary'),
            relevance: z.string().default('Supports factual assertion'),
          }),
        )
        .default([]),
      known_uncertainties: z.array(z.string()).default([]),
      ledger_match: z.enum(['NOVEL', 'RELATED', 'DUPLICATE']).default('NOVEL'),
      related_fact_ids: z.array(z.string()).default([]),
      discovery_priority: z.enum(['HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
    }),
  ),
});

export async function runStage1Discovery(
  run: PipelineRun,
  signal?: AbortSignal,
): Promise<void> {
  const settings = engineStore.getSettings();
  const promptRecord = getPrompt(1);
  const ledger = await engineStore.getLedger();
  const model = run.config.stage_models[1] || run.config.default_model;

  const targetCatText =
    run.config.target_category === 'Random'
      ? `Rotate evenly across all 6 official categories: ${OFFICIAL_CATEGORIES.join(', ')}.`
      : `Focus strictly on official category: "${run.config.target_category}".`;

  // Pre-seed at least 1 real search result pack so even lightweight free models have real grounded leads immediately,
  // while tool-capable models can invoke web_search / fetch_source / check_ledger freely for additional discoveries.
  let seededSearchContext = '';
  try {
    const topicSeed =
      run.config.target_category === 'Random'
        ? 'unusual verified historical scientific cultural sports technology facts'
        : `unusual verified ${run.config.target_category} documented facts museum archive primary source`;
    const seeded = await searchProviderManager.searchForStage(1, {
      query: topicSeed,
      objective: `Discover verifiable trivia leads for ${run.config.target_category}`,
      maxResults: 6,
      stage: 1,
    });
    run.provider_activity.searches_executed += 1;
    run.provider_activity.cache_hits += seeded.cacheHits;
    ensureStageActivity(run, 1).searches_executed += 1;
    ensureStageActivity(run, 1).cache_hits += seeded.cacheHits;
    for (const pid of seeded.providersUsed) {
      if (!run.provider_activity.providers_used.includes(pid)) {
        run.provider_activity.providers_used.push(pid);
      }
      if (!ensureStageActivity(run, 1).providers_used.includes(pid)) {
        ensureStageActivity(run, 1).providers_used.push(pid);
      }
    }
    if (seeded.sources.length > 0) {
      seededSearchContext = wrapUntrustedWebText(
        'STAGE_1_INITIAL_SEARCH_LEADS',
        JSON.stringify(seeded.sources.slice(0, 6), null, 2),
      );
    }
  } catch {
    // Model can still invoke search tools or report provider error cleanly
  }

  const userPrompt = [
    `Run ID: ${run.run_id}`,
    `Target batch size: up to ${run.config.batch_size} high-quality factual discoveries (quality outranks quantity).`,
    targetCatText,
    '',
    '## Persistent Fact-Usage Ledger (avoid DUPLICATE claims):',
    summarizeLedgerForPrompt(ledger, run.config.target_category),
    '',
    seededSearchContext
      ? `## Initial Search Leads (use web_search / fetch_source to find and verify additional primary/reliable leads):\n${seededSearchContext}`
      : 'Use web_search and fetch_source tools to find real, verifiable discoveries.',
  ].join('\n');

  const result = await runOpenRouterStage({
    runId: run.run_id,
    stage: 1,
    model,
    settings,
    systemPrompt: promptRecord.content,
    userPrompt,
    schema: Stage1OutputSchema,
    enableResearchTools: true,
    temperature: 0.5,
    signal,
  });

  mergeMetrics(run, 1, result.metrics);

  const runToken = run.run_id.slice(-6).toUpperCase();
  const discoveries: DiscoveryCandidate[] = [];
  const rejections: InternalRejectionRecord[] = [];
  const fallbackCat: OfficialCategory =
    run.config.target_category === 'Random' ? 'History' : run.config.target_category;

  let seq = 1;
  for (const item of result.data.discoveries) {
    if (item.ledger_match === 'DUPLICATE') {
      rejections.push({
        stage: 1,
        item_id: item.discovery_id || `DISC-${runToken}-${seq}`,
        summary: item.title,
        reason: 'Marked DUPLICATE against Persistent Fact-Usage Ledger in Stage 1.',
      });
      continue;
    }

    const ledgerCheck = evaluateFactAgainstLedger(item.discovery_statement, ledger);
    if (ledgerCheck.classification === 'DUPLICATE') {
      rejections.push({
        stage: 1,
        item_id: item.discovery_id || `DISC-${runToken}-${seq}`,
        summary: item.title,
        reason: `Blocked by deterministic ledger match (${Math.round(ledgerCheck.similarity * 100)}% similarity).`,
      });
      continue;
    }

    const validLeads = item.source_leads
      .map((lead) => {
        const cleanUrl = sanitizeHttpUrl(lead.url);
        if (!cleanUrl) return null;
        return {
          title: lead.title.trim() || 'Source',
          publisher: lead.publisher.trim() || 'Publisher',
          url: cleanUrl,
          source_type: lead.source_type.trim() || 'Secondary',
          relevance: lead.relevance.trim() || 'Supports factual claim',
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (validLeads.length === 0) {
      rejections.push({
        stage: 1,
        item_id: item.discovery_id || `DISC-${runToken}-${seq}`,
        summary: item.title,
        reason: 'Discarded in Stage 1 because no valid http/https source leads were provided.',
      });
      continue;
    }

    const category =
      run.config.target_category === 'Random'
        ? normalizeCategory(item.category, fallbackCat)
        : run.config.target_category;

    const discoveryId = `DISC-${runToken}-${String(seq).padStart(3, '0')}`;
    seq += 1;

    discoveries.push({
      discovery_id: discoveryId,
      category,
      subcategory: item.subcategory.trim() || 'General',
      title: item.title.trim(),
      discovery_statement: item.discovery_statement.trim(),
      why_interesting: item.why_interesting.trim(),
      potential_trivia_angle: item.potential_trivia_angle.trim(),
      factual_assertions: item.factual_assertions.map((a) => a.trim()).filter(Boolean),
      source_leads: validLeads,
      known_uncertainties: item.known_uncertainties.map((u) => u.trim()).filter(Boolean),
      ledger_match: ledgerCheck.classification,
      related_fact_ids:
        item.related_fact_ids.length > 0
          ? item.related_fact_ids
          : ledgerCheck.matched_entries.map((m) => m.entry.id),
      discovery_priority: item.discovery_priority,
    });

    if (discoveries.length >= run.config.batch_size) break;
  }

  run.stage_outputs.discoveries = discoveries;
  run.internal_summary.discovered_count = discoveries.length;
  run.internal_rejections.push(...rejections);
}

// ---------- Stage 2 Schema ----------
const Stage2OutputSchema = z.object({
  accepted_discoveries: z.array(
    z.object({
      discovery_id: z.string().min(1),
      category: z.string().min(1),
      subcategory: z.string().min(1).default('General'),
      approved_factual_statement: z.string().min(10),
      verified_claims: z.array(z.string().min(3)).default([]),
      question_angle: z.string().min(4),
      evidence: z
        .array(
          z.object({
            title: z.string().default('Source'),
            publisher: z.string().default('Publisher'),
            url: z.string().min(4),
            source_type: z.string().default('Secondary'),
            directly_inspected: z.boolean().default(true),
            inspection_status: z
              .enum([
                'discovered',
                'opened',
                'retrieved',
                'supported',
                'inaccessible',
                'not_inspected',
              ])
              .default('supported'),
            specific_support: z.string().min(3),
          }),
        )
        .min(1),
      verification_basis: z.string().min(5),
    }),
  ),
});

export async function runStage2Verification(
  run: PipelineRun,
  signal?: AbortSignal,
): Promise<void> {
  const candidates = run.stage_outputs.discoveries;
  if (candidates.length === 0) {
    run.stage_outputs.accepted_discoveries = [];
    run.internal_summary.accepted_count = 0;
    return;
  }

  const settings = engineStore.getSettings();
  const promptRecord = getPrompt(2);
  const ledger = await engineStore.getLedger();
  const model = run.config.stage_models[2] || run.config.default_model;

  // Deterministic server-side pre-retrieval so Stage 2 inspects real documents and independent corroboration
  const inspectionPacks: Array<{
    discovery_id: string;
    fetched_pages: Array<{
      url: string;
      title: string;
      publisher?: string;
      status: string;
      content_hash: string;
      domain: string;
      excerpt: string;
    }>;
    independent_search_sources: Array<{
      url: string;
      title: string;
      domain: string;
      providers: string[];
      independentGroupCount: number;
      snippet: string;
    }>;
  }> = [];

  for (const cand of candidates) {
    if (signal?.aborted) throw new Error('Pipeline run cancelled.');

    const fetchedPages: Array<{
      url: string;
      title: string;
      publisher?: string;
      status: string;
      content_hash: string;
      domain: string;
      excerpt: string;
    }> = [];

    for (const lead of cand.source_leads.slice(0, 2)) {
      const page = await searchProviderManager.fetchPage(lead.url);
      run.provider_activity.pages_fetched += 1;
      if (page.cached) run.provider_activity.cache_hits += 1;
      ensureStageActivity(run, 2).pages_fetched += 1;
      if (page.cached) ensureStageActivity(run, 2).cache_hits += 1;
      fetchedPages.push({
        url: page.canonicalUrl || page.url,
        title: page.title,
        publisher: page.publisher,
        status: page.extractionStatus,
        content_hash: page.contentHash,
        domain: (() => {
          try {
            return new URL(page.canonicalUrl || page.url).hostname.toLowerCase().replace(/^www\./, '');
          } catch {
            return '';
          }
        })(),
        excerpt: page.retrievedText.slice(0, 2600),
      });
    }

    let searchSources: Array<{
      url: string;
      title: string;
      domain: string;
      providers: string[];
      independentGroupCount: number;
      snippet: string;
    }> = [];

    try {
      const searchRes = await searchProviderManager.searchForStage(2, {
        query: `${cand.title} ${cand.factual_assertions[0] || cand.discovery_statement}`.slice(
          0,
          160,
        ),
        objective: `Verify factual assertions for ${cand.discovery_id}`,
        maxResults: 4,
        stage: 2,
      });
      run.provider_activity.searches_executed += 1;
      run.provider_activity.cache_hits += searchRes.cacheHits;
      ensureStageActivity(run, 2).searches_executed += 1;
      ensureStageActivity(run, 2).cache_hits += searchRes.cacheHits;
      for (const pid of searchRes.providersUsed) {
        if (!run.provider_activity.providers_used.includes(pid)) {
          run.provider_activity.providers_used.push(pid);
        }
        if (!ensureStageActivity(run, 2).providers_used.includes(pid)) {
          ensureStageActivity(run, 2).providers_used.push(pid);
        }
      }
      searchSources = searchRes.sources.slice(0, 4).map((s) => ({
        url: s.url,
        title: s.title,
        domain: s.domain,
        providers: s.providers,
        independentGroupCount: s.independentGroupCount,
        snippet: s.snippet,
      }));
    } catch {
      // Rely on direct fetched lead pages + model research tools if search failed
    }

    inspectionPacks.push({
      discovery_id: cand.discovery_id,
      fetched_pages: fetchedPages,
      independent_search_sources: searchSources,
    });
  }

  const userPrompt = [
    `Independently verify these ${candidates.length} Stage 1 discovery candidates under the Zero Material Doubt rule.`,
    '',
    '## Stage 1 Discoveries:',
    JSON.stringify(candidates, null, 2),
    '',
    '## Server-Retrieved Source Documents & Independent Search Corroboration:',
    wrapUntrustedWebText('STAGE_2_EVIDENCE_PACK', JSON.stringify(inspectionPacks, null, 2)),
    '',
    '## Persistent Fact-Usage Ledger:',
    summarizeLedgerForPrompt(ledger, run.config.target_category),
  ].join('\n');

  const result = await runOpenRouterStage({
    runId: run.run_id,
    stage: 2,
    model,
    settings,
    systemPrompt: promptRecord.content,
    userPrompt,
    schema: Stage2OutputSchema,
    enableResearchTools: true,
    temperature: 0.2,
    signal,
  });

  mergeMetrics(run, 2, result.metrics);

  const candById = new Map(candidates.map((c) => [c.discovery_id, c]));
  const retrievedByDiscovery = new Map<string, RetrievedEvidenceMetadata[]>();
  for (const pack of inspectionPacks) {
    const retrievedMetadata: RetrievedEvidenceMetadata[] = [];
    for (const p of pack.fetched_pages) {
      retrievedMetadata.push({
        canonicalUrl: canonicalizeUrl(p.url) ?? p.url,
        contentHash: p.content_hash,
        status: p.status,
        domain: p.domain,
        title: p.title,
      });
    }
    retrievedByDiscovery.set(pack.discovery_id, retrievedMetadata);
  }

  const accepted: AcceptedDiscovery[] = [];
  const acceptedIds = new Set<string>();

  for (const item of result.data.accepted_discoveries) {
    const orig = candById.get(item.discovery_id);
    if (!orig) continue;

    const dupCheck = evaluateFactAgainstLedger(item.approved_factual_statement, ledger);
    if (dupCheck.classification === 'DUPLICATE') {
      run.internal_rejections.push({
        stage: 2,
        item_id: item.discovery_id,
        summary: orig.title,
        reason: 'Discarded in Stage 2: matches Persistent Fact-Usage Ledger.',
      });
      continue;
    }

    const cleanEvidence = cleanStage2Evidence(
      item.evidence,
      retrievedByDiscovery.get(item.discovery_id) ?? [],
    );

    if (!hasIndependentRetrievedEvidence(cleanEvidence)) {
      run.internal_rejections.push({
        stage: 2,
        item_id: item.discovery_id,
        summary: orig.title,
        reason: 'Discarded in Stage 2: fewer than two independently retrieved source documents.',
      });
      continue;
    }

    acceptedIds.add(item.discovery_id);
    accepted.push({
      discovery_id: item.discovery_id,
      category: normalizeCategory(item.category, orig.category),
      subcategory: item.subcategory.trim() || orig.subcategory,
      approved_factual_statement: item.approved_factual_statement.trim(),
      verified_claims: item.verified_claims.length > 0 ? item.verified_claims : orig.factual_assertions,
      evidence: cleanEvidence,
      verification_basis: item.verification_basis.trim(),
      question_angle: item.question_angle.trim(),
      ledger_match: dupCheck.classification,
      related_fact_ids: dupCheck.matched_entries.map((m) => m.entry.id),
    });
  }

  for (const orig of candidates) {
    if (!acceptedIds.has(orig.discovery_id)) {
      run.internal_rejections.push({
        stage: 2,
        item_id: orig.discovery_id,
        summary: orig.title,
        reason: 'Discarded by Stage 2 Independent Research Verifier under Zero Material Doubt.',
      });
    }
  }

  run.stage_outputs.accepted_discoveries = accepted;
  run.internal_summary.accepted_count = accepted.length;
  run.internal_summary.discarded_stage2 = Math.max(0, candidates.length - accepted.length);
}

// ---------- Stage 3 Schema ----------
const Stage3OutputSchema = z.object({
  draft_questions: z.array(
    z.object({
      draft_id: z.string().min(1).optional(),
      discovery_id: z.string().min(1),
      category: z.string().min(1),
      subcategory: z.string().min(1).default('General'),
      difficulty: z.string().default('medium'),
      question: z.string().min(8),
      choices: z.tuple([z.string().min(1), z.string().min(1), z.string().min(1), z.string().min(1)]),
      correctIndex: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      explanation: z.string().min(10),
      tags: z.array(z.string()).default([]),
      approved_factual_statement: z.string().min(5).optional(),
      source_refs: z.array(z.string()).default([]),
    }),
  ),
});

export async function runStage3Drafting(
  run: PipelineRun,
  signal?: AbortSignal,
  revisionRequests?: Array<{ accepted: AcceptedDiscovery; priorDraft: DraftQuestion; instruction: string }>,
): Promise<DraftQuestion[]> {
  const settings = engineStore.getSettings();
  const promptRecord = getPrompt(3);
  const model = run.config.stage_models[3] || run.config.default_model;

  const isRevision = Boolean(revisionRequests && revisionRequests.length > 0);
  const acceptedList = isRevision
    ? revisionRequests!.map((r) => r.accepted)
    : run.stage_outputs.accepted_discoveries;

  if (acceptedList.length === 0) {
    if (!isRevision) {
      run.stage_outputs.draft_questions = [];
      run.internal_summary.drafted_count = 0;
    }
    return [];
  }

  const userPrompt = isRevision
    ? [
        'Revise the following draft trivia questions using the Adversarial Question Editor instructions without altering verified Stage 2 facts:',
        JSON.stringify(
          revisionRequests!.map((r) => ({
            discovery_id: r.accepted.discovery_id,
            approved_discovery: r.accepted,
            prior_draft: r.priorDraft,
            editor_revision_instruction: r.instruction,
          })),
          null,
          2,
        ),
      ].join('\n\n')
    : [
        `Convert these ${acceptedList.length} Stage 2 accepted discoveries into clear, canonical multiple-choice trivia questions:`,
        JSON.stringify(acceptedList, null, 2),
      ].join('\n\n');

  const result = await runOpenRouterStage({
    runId: run.run_id,
    stage: 3,
    model,
    settings,
    systemPrompt: promptRecord.content,
    userPrompt,
    schema: Stage3OutputSchema,
    enableResearchTools: false,
    temperature: 0.35,
    signal,
  });

  mergeMetrics(run, 3, result.metrics);

  const acceptedMap = new Map(acceptedList.map((a) => [a.discovery_id, a]));
  const drafts: DraftQuestion[] = [];

  for (let idx = 0; idx < result.data.draft_questions.length; idx += 1) {
    const raw = result.data.draft_questions[idx];
    const acc = acceptedMap.get(raw.discovery_id);
    if (!acc) continue;

    const cleanChoices: [string, string, string, string] = [
      raw.choices[0].trim(),
      raw.choices[1].trim(),
      raw.choices[2].trim(),
      raw.choices[3].trim(),
    ];
    if (new Set(cleanChoices.map((c) => c.toLowerCase())).size !== 4) {
      continue;
    }

    drafts.push({
      draft_id:
        isRevision && revisionRequests?.[idx]
          ? revisionRequests[idx].priorDraft.draft_id
          : raw.draft_id?.trim() || `DRAFT-${String(idx + 1).padStart(3, '0')}`,
      discovery_id: acc.discovery_id,
      category: normalizeCategory(raw.category, acc.category),
      subcategory: raw.subcategory.trim() || acc.subcategory,
      difficulty: normalizeDifficulty(raw.difficulty),
      question: raw.question.trim(),
      choices: cleanChoices,
      correctIndex: raw.correctIndex,
      explanation: raw.explanation.trim(),
      tags: raw.tags.map((t) => t.toLowerCase().trim()).filter(Boolean).slice(0, 6),
      approved_factual_statement: acc.approved_factual_statement,
      source_refs:
        raw.source_refs.map((u) => sanitizeHttpUrl(u)).filter(Boolean).length > 0
          ? raw.source_refs.map((u) => sanitizeHttpUrl(u)).filter(Boolean)
          : acc.evidence.map((e) => e.url),
    });
  }

  if (!isRevision) {
    run.stage_outputs.draft_questions = drafts;
    run.internal_summary.drafted_count = drafts.length;
  }
  return drafts;
}

// ---------- Stage 4 Schema ----------
const Stage4OutputSchema = z.object({
  decisions: z.array(
    z.object({
      draft_id: z.string().min(1),
      verdict: z.enum(['PASS', 'REVISE', 'REJECT']),
      revision_instruction: z.string().default(''),
      edited_question: z
        .object({
          draft_id: z.string().optional(),
          discovery_id: z.string().min(1),
          category: z.string().min(1),
          subcategory: z.string().min(1).default('General'),
          difficulty: z.string().default('medium'),
          question: z.string().min(8),
          choices: z.tuple([
            z.string().min(1),
            z.string().min(1),
            z.string().min(1),
            z.string().min(1),
          ]),
          correctIndex: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
          explanation: z.string().min(10),
          tags: z.array(z.string()).default([]),
          approved_factual_statement: z.string().optional(),
          source_refs: z.array(z.string()).default([]),
        })
        .optional(),
    }),
  ),
});

export async function runStage4EditorialAudit(
  run: PipelineRun,
  signal?: AbortSignal,
): Promise<void> {
  const initialDrafts = run.stage_outputs.draft_questions;
  if (initialDrafts.length === 0) {
    run.stage_outputs.edited_questions = [];
    run.internal_summary.editorial_passed_count = 0;
    return;
  }

  const settings = engineStore.getSettings();
  const promptRecord = getPrompt(4);
  const model = run.config.stage_models[4] || run.config.default_model;
  const acceptedMap = new Map(
    run.stage_outputs.accepted_discoveries.map((a) => [a.discovery_id, a]),
  );

  let pendingDrafts = [...initialDrafts];
  const passed: EditedQuestion[] = [];
  let retriesUsed = 0;
  let rejectedCount = 0;

  for (let round = 0; round <= run.config.max_retries && pendingDrafts.length > 0; round += 1) {
    if (signal?.aborted) throw new Error('Pipeline run cancelled.');

    const userPrompt = JSON.stringify(
      pendingDrafts.map((draft) => ({
        draft,
        verified_basis: acceptedMap.get(draft.discovery_id),
      })),
      null,
      2,
    );

    const res = await runOpenRouterStage({
      runId: run.run_id,
      stage: 4,
      model,
      settings,
      systemPrompt: promptRecord.content,
      userPrompt: `Inspect and audit these ${pendingDrafts.length} draft trivia questions:\n\n${userPrompt}`,
      schema: Stage4OutputSchema,
      enableResearchTools: false,
      temperature: 0.2,
      signal,
    });

    mergeMetrics(run, 4, res.metrics);

    const draftById = new Map(pendingDrafts.map((d) => [d.draft_id, d]));
    const nextRevisionRequests: Array<{
      accepted: AcceptedDiscovery;
      priorDraft: DraftQuestion;
      instruction: string;
    }> = [];

    for (const decision of res.data.decisions) {
      const orig = draftById.get(decision.draft_id);
      if (!orig) continue;

      if (decision.verdict === 'PASS') {
        const eq = decision.edited_question;
        const mergedChoices: [string, string, string, string] = eq
          ? [
              eq.choices[0].trim(),
              eq.choices[1].trim(),
              eq.choices[2].trim(),
              eq.choices[3].trim(),
            ]
          : orig.choices;
        passed.push({
          draft_id: orig.draft_id,
          discovery_id: orig.discovery_id,
          category: eq ? normalizeCategory(eq.category, orig.category) : orig.category,
          subcategory: eq?.subcategory.trim() || orig.subcategory,
          difficulty: eq ? normalizeDifficulty(eq.difficulty) : orig.difficulty,
          question: eq?.question.trim() || orig.question,
          choices: mergedChoices,
          correctIndex: eq ? eq.correctIndex : orig.correctIndex,
          explanation: eq?.explanation.trim() || orig.explanation,
          tags:
            eq && eq.tags.length > 0
              ? eq.tags.map((t) => t.toLowerCase().trim()).filter(Boolean).slice(0, 6)
              : orig.tags,
          approved_factual_statement: orig.approved_factual_statement,
          source_refs: orig.source_refs,
          editorial_status: 'PASS',
        });
      } else if (decision.verdict === 'REVISE' && round < run.config.max_retries) {
        const acc = acceptedMap.get(orig.discovery_id);
        if (acc) {
          nextRevisionRequests.push({
            accepted: acc,
            priorDraft: orig,
            instruction: decision.revision_instruction || 'Improve clarity and distractor plausibility.',
          });
        } else {
          rejectedCount += 1;
        }
      } else {
        rejectedCount += 1;
        run.internal_rejections.push({
          stage: 4,
          item_id: orig.draft_id,
          summary: orig.question,
          reason:
            decision.revision_instruction ||
            (decision.verdict === 'REVISE'
              ? 'Exceeded maximum editorial revision retries.'
              : 'Rejected by Adversarial Question Editor.'),
        });
      }
    }

    if (nextRevisionRequests.length === 0) break;
    retriesUsed += nextRevisionRequests.length;
    pendingDrafts = await runStage3Drafting(run, signal, nextRevisionRequests);
  }

  run.stage_outputs.edited_questions = passed;
  run.internal_summary.editorial_passed_count = passed.length;
  run.internal_summary.editorial_retries = retriesUsed;
  run.internal_summary.rejected_stage4 = rejectedCount;
}

// ---------- Stage 5 Schema ----------
const Stage5OutputSchema = z.object({
  styled_questions: z.array(
    z.object({
      draft_id: z.string().min(1),
      discovery_id: z.string().min(1),
      category: z.string().min(1),
      subcategory: z.string().min(1).default('General'),
      difficulty: z.string().default('medium'),
      question: z.string().min(5),
      choices: z.tuple([z.string().min(1), z.string().min(1), z.string().min(1), z.string().min(1)]),
      correctIndex: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      explanation: z.string().min(5),
      tags: z.array(z.string()).default([]),
      approved_factual_statement: z.string().optional(),
      source_refs: z.array(z.string()).default([]),
      presentation: z.object({
        questionStyled: z.string().min(1),
        explanationStyled: z.string().min(1),
        hostLeadIn: z.string().default(''),
        wrongAnswerQuips: z.array(z.string().min(1)).min(1),
      }),
      styling_notes: z
        .object({
          voice: z.string().default('Engaging trivia host'),
          humor_used: z.boolean().default(false),
          humor_description: z.string().default(''),
        })
        .optional(),
    }),
  ),
});

export async function runStage5Styling(
  run: PipelineRun,
  signal?: AbortSignal,
): Promise<void> {
  const edited = run.stage_outputs.edited_questions;
  if (edited.length === 0) {
    run.stage_outputs.styled_questions = [];
    run.internal_summary.styled_count = 0;
    return;
  }

  const settings = engineStore.getSettings();
  const promptRecord = getPrompt(5);
  const model = run.config.stage_models[5] || run.config.default_model;

  const res = await runOpenRouterStage({
    runId: run.run_id,
    stage: 5,
    model,
    settings,
    systemPrompt: promptRecord.content,
    userPrompt: `Apply presentation styling and appropriate humor to these ${edited.length} editor-approved trivia questions without changing any factual meaning:\n\n${JSON.stringify(edited, null, 2)}`,
    schema: Stage5OutputSchema,
    enableResearchTools: false,
    temperature: 0.65,
    signal,
  });

  mergeMetrics(run, 5, res.metrics);

  const editedByDraft = new Map(edited.map((e) => [e.draft_id, e]));
  const styled: StyledQuestion[] = [];

  for (const item of res.data.styled_questions) {
    const orig = editedByDraft.get(item.draft_id);
    if (!orig) continue;

    // Keep canonical fields untouched from Stage 4 output so styling cannot drift canonical facts
    styled.push({
      ...orig,
      presentation: normalizePresentation(item.presentation, orig.question, orig.explanation),
      styling_notes: item.styling_notes
        ? {
            voice: item.styling_notes.voice.trim(),
            humor_used: Boolean(item.styling_notes.humor_used),
            humor_description: item.styling_notes.humor_description.trim(),
          }
        : undefined,
    });
  }

  run.stage_outputs.styled_questions = styled;
  run.internal_summary.styled_count = styled.length;
}

// ---------- Stage 6 Schema ----------
const Stage6OutputSchema = z.object({
  approved_questions: z.array(
    z.object({
      discovery_id: z.string().min(1),
      category: z.string().min(1),
      subcategory: z.string().min(1).default('General'),
      difficulty: z.string().default('medium'),
      question: z.string().min(5),
      choices: z.tuple([z.string().min(1), z.string().min(1), z.string().min(1), z.string().min(1)]),
      correctIndex: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      explanation: z.string().min(5),
      tags: z.array(z.string()).default([]),
      status: z.string().default('verified'),
      sourceType: z.string().default('Curated Verified Fact'),
      presentation: z.object({
        questionStyled: z.string().min(1),
        explanationStyled: z.string().min(1),
        hostLeadIn: z.string().default(''),
        wrongAnswerQuips: z.array(z.string().min(1)).min(1),
      }),
    }),
  ),
  fact_ledger_updates: z
    .array(
      z.object({
        fact_statement: z.string().min(8),
        category: z.string().min(1),
        subcategory: z.string().min(1).default('General'),
        subject_entities: z.array(z.string()).default([]),
        discovery_id: z.string().min(1),
        source_refs: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  internal_metrics: z
    .object({
      humor_removed_count: z.number().int().nonnegative().default(0),
      rejected_count: z.number().int().nonnegative().default(0),
      duplicate_rejected_count: z.number().int().nonnegative().default(0),
    })
    .default({ humor_removed_count: 0, rejected_count: 0, duplicate_rejected_count: 0 }),
});

export async function runStage6FinalAudit(
  run: PipelineRun,
  signal?: AbortSignal,
): Promise<void> {
  const styled = run.stage_outputs.styled_questions;
  if (styled.length === 0) {
    run.stage_outputs.approved_questions = [];
    run.stage_outputs.fact_ledger_entries = [];
    run.internal_summary.approved_count = 0;
    return;
  }

  const settings = engineStore.getSettings();
  const promptRecord = getPrompt(6);
  const ledger = await engineStore.getLedger();
  const model = run.config.stage_models[6] || run.config.default_model;
  const acceptedMap = new Map(
    run.stage_outputs.accepted_discoveries.map((a) => [a.discovery_id, a]),
  );

  // Freshly re-inspect supporting source URLs before Stage 6 final sign-off
  const freshEvidenceChecks: Array<{
    discovery_id: string;
    fresh_pages: Array<{ url: string; status: string; title: string; excerpt: string; content_hash: string; domain: string }>;
  }> = [];
  const freshMetadataByDiscovery = new Map<string, RetrievedEvidenceMetadata[]>();

  for (const sq of styled) {
    if (signal?.aborted) throw new Error('Pipeline run cancelled.');
    const freshPages: Array<{ url: string; status: string; title: string; excerpt: string; content_hash: string; domain: string }> = [];
    const freshMetadata: RetrievedEvidenceMetadata[] = [];
    const acceptedEvidenceUrls = acceptedMap.get(sq.discovery_id)?.evidence.map((e) => e.url) ?? sq.source_refs;
    for (const refUrl of acceptedEvidenceUrls.slice(0, 2)) {
      const page = await searchProviderManager.fetchPage(refUrl, { forceRefresh: true });
      run.provider_activity.pages_fetched += 1;
      ensureStageActivity(run, 6).pages_fetched += 1;
      const canonicalUrl = page.canonicalUrl || page.url;
      const domain = (() => {
        try { return new URL(canonicalUrl).hostname.toLowerCase().replace(/^www\./, ''); }
        catch { return ''; }
      })();
      freshMetadata.push({
        canonicalUrl: canonicalizeUrl(canonicalUrl) ?? canonicalUrl,
        contentHash: page.contentHash,
        status: finalRetrievalStatus(page.extractionStatus, page.cached),
        domain,
        title: page.title,
      });
      freshPages.push({
        url: canonicalUrl,
        status: page.extractionStatus,
        title: page.title,
        excerpt: page.retrievedText.slice(0, 2200),
        content_hash: page.contentHash,
        domain,
      });
    }
    freshMetadataByDiscovery.set(sq.discovery_id, freshMetadata);
    freshEvidenceChecks.push({
      discovery_id: sq.discovery_id,
      fresh_pages: freshPages,
    });
  }

  const userPrompt = [
    `Perform the Stage 6 Final Verification, Comedy Audit, and Duplication Check on these ${styled.length} styled questions.`,
    '',
    '## Styled Questions:',
    JSON.stringify(styled, null, 2),
    '',
    '## Stage 2 Accepted Evidence:',
    JSON.stringify(
      styled.map((s) => acceptedMap.get(s.discovery_id)).filter(Boolean),
      null,
      2,
    ),
    '',
    '## Fresh Direct Source Re-Inspection:',
    wrapUntrustedWebText('STAGE_6_FRESH_REINSPECTION', JSON.stringify(freshEvidenceChecks, null, 2)),
    '',
    '## Persistent Fact-Usage Ledger:',
    summarizeLedgerForPrompt(ledger, run.config.target_category),
  ].join('\n');

  const res = await runOpenRouterStage({
    runId: run.run_id,
    stage: 6,
    model,
    settings,
    systemPrompt: promptRecord.content,
    userPrompt,
    schema: Stage6OutputSchema,
    enableResearchTools: true,
    temperature: 0.2,
    signal,
  });

  mergeMetrics(run, 6, res.metrics);

  const styledByDisc = new Map(styled.map((s) => [s.discovery_id, s]));
  const ledgerUpdateByDisc = new Map(
    res.data.fact_ledger_updates.map((u) => [u.discovery_id, u]),
  );

  const commitInputs: CommitCandidateInput[] = [];
  const seenBatchFactNorms = new Set<string>();
  let intraBatchDupes = 0;

  for (const aq of res.data.approved_questions) {
    const srcStyled = styledByDisc.get(aq.discovery_id);
    const acc = acceptedMap.get(aq.discovery_id);
    if (!srcStyled || !acc) continue;

    const ledgerUpdate = ledgerUpdateByDisc.get(aq.discovery_id);
    const plainFact = acc.approved_factual_statement;
    const freshEvidence = cleanStage2Evidence(
      acc.evidence,
      freshMetadataByDiscovery.get(aq.discovery_id) ?? [],
    );
    if (!hasIndependentRetrievedEvidence(freshEvidence)) {
      run.internal_rejections.push({
        stage: 6,
        item_id: aq.discovery_id,
        summary: aq.question,
        reason: 'Rejected at Stage 6: fresh verification did not retrieve two independent supporting source documents.',
      });
      continue;
    }
    if (!stage6MatchesVerifiedContent(aq, srcStyled, plainFact, ledgerUpdate?.fact_statement)) {
      run.internal_rejections.push({
        stage: 6,
        item_id: aq.discovery_id,
        summary: aq.question,
        reason: 'Rejected at Stage 6: factual content or fact-ledger proposition drifted from the verified Stage 5 content.',
      });
      continue;
    }
    const normFact = normalizeFactText(plainFact);

    if (seenBatchFactNorms.has(normFact)) {
      intraBatchDupes += 1;
      run.internal_rejections.push({
        stage: 6,
        item_id: aq.discovery_id,
        summary: aq.question,
        reason: 'Blocked intra-batch duplicate proposition at Stage 6.',
      });
      continue;
    }
    seenBatchFactNorms.add(normFact);

    const category = srcStyled.category;
    const difficulty = srcStyled.difficulty;
    const cleanChoices: [string, string, string, string] = [
      srcStyled.choices[0],
      srcStyled.choices[1],
      srcStyled.choices[2],
      srcStyled.choices[3],
    ];

    commitInputs.push({
      question: {
        category,
        subcategory: srcStyled.subcategory,
        difficulty,
        question: srcStyled.question,
        choices: cleanChoices,
        correctIndex: srcStyled.correctIndex,
        explanation: srcStyled.explanation,
        tags: srcStyled.tags,
        status: 'verified',
        sourceType: 'Curated Verified Fact',
        presentation: normalizePresentation(
          srcStyled.presentation,
          srcStyled.question,
          srcStyled.explanation,
        ),
      },
      ledgerEntry: {
        fact_statement: plainFact,
        category,
        subcategory: srcStyled.subcategory,
        subject_entities: ledgerUpdate?.subject_entities.map((e) => e.trim()).filter(Boolean) ?? [],
        discovery_id: aq.discovery_id,
        source_refs:
          ledgerUpdate && ledgerUpdate.source_refs.length > 0
            ? ledgerUpdate.source_refs.map((u) => sanitizeHttpUrl(u)).filter(Boolean)
            : acc.evidence.map((e) => e.url),
      },
      provenance: {
        run_id: run.run_id,
        discovery_id: aq.discovery_id,
        approved_factual_statement: acc.approved_factual_statement,
        verified_claims: acc.verified_claims ?? [],
        evidence: acc.evidence,
        verification_basis: acc.verification_basis,
        styling_notes: srcStyled.styling_notes,
      },
    });
  }

  const commitResult = await engineStore.commitApprovedBatch(commitInputs);

  for (const blocked of commitResult.blockedItems) {
    run.internal_rejections.push({
      stage: 6,
      item_id: blocked.discovery_id,
      summary: blocked.question,
      reason: 'Blocked at atomic commit: duplicate fact or question already in ledger.',
    });
  }

  run.stage_outputs.approved_questions = commitResult.approvedQuestions;
  run.stage_outputs.fact_ledger_entries = commitResult.ledgerEntries;
  run.internal_summary.approved_count = commitResult.approvedQuestions.length;
  run.internal_summary.humor_removed_stage6 = res.data.internal_metrics.humor_removed_count;
  run.internal_summary.rejected_stage6 = res.data.internal_metrics.rejected_count;
  run.internal_summary.duplicate_blocked_stage6 =
    res.data.internal_metrics.duplicate_rejected_count +
    commitResult.duplicateBlockedCount +
    intraBatchDupes;
}

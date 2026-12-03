import crypto from 'crypto';
import path from 'path';
import { z } from 'zod';
import {
  OFFICIAL_CATEGORIES,
  type ActiveStorageInfo,
  type Difficulty,
  type EngineSettings,
  type FactLedgerEntry,
  type LedgerDuplicateCheckResult,
  type ModelRequestRecord,
  type OfficialCategory,
  type PipelineRun,
  type PublicGameQuestion,
  type QuestionPresentation,
  type QuestionProvenance,
  type SchedulerState,
  type StageNumber,
  type StagePromptVersion,
} from '../../shared/types.ts';
import {
  buildDefaultStageModels,
  getDefaultModelFromEnv,
  getEnvDefaultSettings,
  SEARCH_CACHE_SQLITE_PATH,
} from '../config.ts';
import { SqliteEngineStorage } from './sqliteStorage.ts';
import { SupabaseEngineStorage } from './supabaseStorage.ts';

const DEFAULT_NEUTRAL_QUIPS: [string, string, string] = [
  'Not quite — take a closer look at the verified fact.',
  'Close attempt, though the evidence points elsewhere.',
  'Good guess, but that choice misses the mark.',
];

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of',
  'with', 'by', 'from', 'as', 'is', 'was', 'were', 'are', 'be', 'been', 'being',
  'that', 'this', 'these', 'those', 'it', 'its', 'which', 'who', 'whom', 'whose',
  'during', 'into', 'over', 'after', 'before', 'about', 'between', 'under', 'than',
  'first', 'one', 'two', 'also', 'made', 'used', 'became', 'known', 'called',
]);

export function normalizeFactText(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hashNormalizedText(text: string): string {
  return crypto.createHash('sha256').update(normalizeFactText(text)).digest('hex');
}

function extractSignificantTokens(text: string): Set<string> {
  const normalized = normalizeFactText(text);
  return new Set(normalized.split(' ').filter((t) => t.length > 1 && !STOP_WORDS.has(t)));
}

export function computeStatementSimilarity(a: string, b: string): number {
  const normA = normalizeFactText(a);
  const normB = normalizeFactText(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokensA = extractSignificantTokens(a);
  const tokensB = extractSignificantTokens(b);
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const containment = intersection / Math.min(tokensA.size, tokensB.size);
  return Math.max(jaccard, containment * 0.85);
}

export function isValidCategory(value: string): value is OfficialCategory {
  return (OFFICIAL_CATEGORIES as readonly string[]).includes(value);
}

export function normalizeCategory(
  raw: string,
  fallback: OfficialCategory = 'History',
): OfficialCategory {
  const trimmed = (raw || '').trim();
  if (isValidCategory(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  for (const cat of OFFICIAL_CATEGORIES) {
    if (cat.toLowerCase() === lower) return cat;
  }
  if (lower.includes('art') || lower.includes('music')) return 'Art & Music';
  if (lower.includes('pop') || lower.includes('film') || lower.includes('tv') || lower.includes('culture')) {
    return 'Pop Culture';
  }
  if (lower.includes('tech') || lower.includes('comput') || lower.includes('internet')) {
    return 'Technology';
  }
  if (lower.includes('sport') || lower.includes('athlet') || lower.includes('olympic')) {
    return 'Sports';
  }
  if (
    lower.includes('sci') ||
    lower.includes('bio') ||
    lower.includes('phys') ||
    lower.includes('chem') ||
    lower.includes('astron') ||
    lower.includes('math')
  ) {
    return 'Science';
  }
  if (lower.includes('hist')) return 'History';
  return fallback;
}

export function normalizeDifficulty(raw: unknown): Difficulty {
  const lower = String(raw || '').toLowerCase().trim();
  if (lower === 'easy' || lower === 'medium' || lower === 'hard') return lower;
  return 'medium';
}

export function normalizePresentation(
  raw: unknown,
  fallbackQuestion: string,
  fallbackExplanation: string,
): QuestionPresentation {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const questionStyled =
    typeof obj.questionStyled === 'string' && obj.questionStyled.trim()
      ? obj.questionStyled.trim()
      : fallbackQuestion;

  const explanationStyled =
    typeof obj.explanationStyled === 'string' && obj.explanationStyled.trim()
      ? obj.explanationStyled.trim()
      : fallbackExplanation;

  const hostLeadIn =
    typeof obj.hostLeadIn === 'string'
      ? obj.hostLeadIn.trim()
      : '';

  const rawQuips = Array.isArray(obj.wrongAnswerQuips)
    ? obj.wrongAnswerQuips
        .map((q) => (typeof q === 'string' ? q.trim() : ''))
        .filter(Boolean)
    : [];

  const uniqueQuips: string[] = [];
  for (const q of rawQuips) {
    if (!uniqueQuips.includes(q)) uniqueQuips.push(q);
    if (uniqueQuips.length === 3) break;
  }
  for (const fb of DEFAULT_NEUTRAL_QUIPS) {
    if (uniqueQuips.length === 3) break;
    if (!uniqueQuips.includes(fb)) uniqueQuips.push(fb);
  }

  return {
    questionStyled,
    explanationStyled,
    hostLeadIn,
    wrongAnswerQuips: [uniqueQuips[0], uniqueQuips[1], uniqueQuips[2]],
  };
}

export function evaluateFactAgainstLedger(
  candidateStatement: string,
  ledger: FactLedgerEntry[],
  candidateEntities: string[] = [],
): LedgerDuplicateCheckResult {
  const normCandidate = normalizeFactText(candidateStatement);
  const candidateEntitySet = new Set(
    candidateEntities.map((e) => normalizeFactText(e)).filter(Boolean),
  );

  const matches: LedgerDuplicateCheckResult['matched_entries'] = [];
  let maxSimilarity = 0;
  let duplicateMatchFound = false;

  for (const entry of ledger) {
    const normExisting = normalizeFactText(entry.fact_statement);
    let similarity = computeStatementSimilarity(candidateStatement, entry.fact_statement);
    if (normCandidate === normExisting) similarity = 1;

    let entityOverlap = 0;
    if (candidateEntitySet.size > 0 && entry.subject_entities.length > 0) {
      for (const ent of entry.subject_entities) {
        if (candidateEntitySet.has(normalizeFactText(ent))) entityOverlap += 1;
      }
    }

    const isParaphraseDuplicate =
      similarity >= 0.68 || (entityOverlap > 0 && similarity >= 0.58);
    if (isParaphraseDuplicate) {
      duplicateMatchFound = true;
    }

    if (similarity >= 0.35 || entityOverlap > 0) {
      let reason = 'Shared subject entities';
      if (similarity >= 0.95) {
        reason = 'Exact or near-identical normalized factual statement';
      } else if (isParaphraseDuplicate) {
        reason = 'High semantic token overlap indicating duplicate proposition';
      } else if (similarity >= 0.42) {
        reason = 'Moderate lexical overlap with existing factual entry';
      }
      matches.push({
        entry,
        similarity: Number(similarity.toFixed(3)),
        reason,
      });
    }

    if (similarity > maxSimilarity) maxSimilarity = similarity;
  }

  matches.sort((a, b) => b.similarity - a.similarity);
  const topMatches = matches.slice(0, 5);

  let classification: LedgerDuplicateCheckResult['classification'] = 'NOVEL';
  if (duplicateMatchFound || maxSimilarity >= 0.68) {
    classification = 'DUPLICATE';
  } else if (maxSimilarity >= 0.38 || topMatches.length > 0) {
    classification = 'RELATED';
  }

  return {
    classification,
    similarity: Number(maxSimilarity.toFixed(3)),
    matched_entries: topMatches,
  };
}

export const PublicGameQuestionSchema = z.object({
  id: z.string().min(1),
  category: z.enum(OFFICIAL_CATEGORIES),
  subcategory: z.string().min(1),
  difficulty: z.enum(['easy', 'medium', 'hard']),
  question: z.string().min(5),
  choices: z.tuple([z.string().min(1), z.string().min(1), z.string().min(1), z.string().min(1)]),
  correctIndex: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  explanation: z.string().min(1),
  tags: z.array(z.string()),
  status: z.literal('verified'),
  sourceType: z.literal('Curated Verified Fact'),
  presentation: z.object({
    questionStyled: z.string().min(1),
    explanationStyled: z.string().min(1),
    hostLeadIn: z.string(),
    wrongAnswerQuips: z.tuple([z.string().min(1), z.string().min(1), z.string().min(1)]),
  }).strict(),
}).strict();

export function toPublicTriviaQuestion(q: PublicGameQuestion): PublicGameQuestion {
  return {
    id: q.id,
    category: q.category,
    subcategory: q.subcategory,
    difficulty: q.difficulty,
    question: q.question,
    choices: [q.choices[0], q.choices[1], q.choices[2], q.choices[3]],
    correctIndex: q.correctIndex,
    explanation: q.explanation,
    tags: q.tags,
    status: 'verified',
    sourceType: 'Curated Verified Fact',
    presentation: {
      questionStyled: q.presentation.questionStyled,
      explanationStyled: q.presentation.explanationStyled,
      hostLeadIn: q.presentation.hostLeadIn,
      wrongAnswerQuips: [
        q.presentation.wrongAnswerQuips[0],
        q.presentation.wrongAnswerQuips[1],
        q.presentation.wrongAnswerQuips[2],
      ],
    },
  };
}

export interface CommitCandidateInput {
  question: Omit<PublicGameQuestion, 'id'>;
  ledgerEntry: Omit<FactLedgerEntry, 'id' | 'question_id' | 'approved_at'>;
  provenance: Omit<QuestionProvenance, 'question_id' | 'approved_at'>;
}

export interface CommitResult {
  approvedQuestions: PublicGameQuestion[];
  ledgerEntries: FactLedgerEntry[];
  duplicateBlockedCount: number;
  blockedItems: Array<{ discovery_id: string; question: string }>;
}

export class EngineStore {
  public readonly sqlite: SqliteEngineStorage;
  public readonly supabase: SupabaseEngineStorage;
  private supabaseProbeCache: { ready: boolean; note?: string; checkedAt: number } | null = null;
  private lockQueue: Promise<void> = Promise.resolve();

  constructor(sqliteDbPath?: string) {
    this.sqlite = new SqliteEngineStorage(sqliteDbPath);
    this.supabase = new SupabaseEngineStorage();
  }

  private withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.lockQueue.then(() => fn());
    this.lockQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  public getSettings(): EngineSettings {
    const defaults = getEnvDefaultSettings();
    const saved = this.sqlite.getSettings();
    if (!saved) return defaults;
    return {
      ...defaults,
      ...saved,
      stage_models: {
        ...buildDefaultStageModels(saved.default_model || defaults.default_model),
        ...(saved.stage_models ?? {}),
      },
      provider_enabled: {
        ...defaults.provider_enabled,
        ...(saved.provider_enabled ?? {}),
      },
    };
  }

  public async saveSettings(patch: Partial<EngineSettings>): Promise<EngineSettings> {
    return this.withLock(() => {
      const current = this.getSettings();
      const next: EngineSettings = {
        ...current,
        ...patch,
        stage_models: patch.stage_models
          ? { ...current.stage_models, ...patch.stage_models }
          : current.stage_models,
        provider_enabled: patch.provider_enabled
          ? { ...current.provider_enabled, ...patch.provider_enabled }
          : current.provider_enabled,
      };
      this.sqlite.saveSettings(next);
      this.supabaseProbeCache = null;
      return next;
    });
  }

  public getSchedulerState(): SchedulerState {
    const defaultModel = getDefaultModelFromEnv();
    const saved = this.sqlite.getScheduler();
    return {
      enabled: false,
      interval_minutes: 10,
      max_batches: 0,
      batches_completed: 0,
      model: defaultModel,
      target_category: 'Random',
      batch_size: 10,
      max_retries: 2,
      next_run_at: null,
      last_run_id: null,
      last_error: null,
      ...saved,
    };
  }

  public async saveSchedulerState(state: SchedulerState): Promise<void> {
    await this.withLock(() => {
      this.sqlite.saveScheduler(state);
    });
  }

  public async getStorageInfo(): Promise<ActiveStorageInfo> {
    const settings = this.getSettings();
    const supabaseConfigured = this.supabase.isConfigured();
    let probe = this.supabaseProbeCache;
    if (!probe || Date.now() - probe.checkedAt > 30_000) {
      const res = await this.supabase.probeReady();
      probe = { ...res, checkedAt: Date.now() };
      this.supabaseProbeCache = probe;
    }

    let activeBackend: 'sqlite' | 'supabase' = 'sqlite';
    if (settings.storage_backend === 'supabase' && probe.ready) {
      activeBackend = 'supabase';
    } else if (settings.storage_backend === 'auto' && supabaseConfigured && probe.ready) {
      activeBackend = 'supabase';
    }

    return {
      configuredMode: settings.storage_backend,
      activeBackend,
      supabaseConfigured,
      supabaseReady: probe.ready,
      supabaseNote: probe.note,
      sqlitePath: path.relative(process.cwd(), this.sqlite.dbPath) || this.sqlite.dbPath,
      searchCacheSqlitePath:
        path.relative(process.cwd(), SEARCH_CACHE_SQLITE_PATH) || SEARCH_CACHE_SQLITE_PATH,
    };
  }

  public async getRuns(): Promise<PipelineRun[]> {
    const info = await this.getStorageInfo();
    if (info.activeBackend === 'supabase') {
      return this.supabase.getRuns();
    }
    return this.sqlite.getRuns();
  }

  public async getRunById(runId: string): Promise<PipelineRun | null> {
    const info = await this.getStorageInfo();
    if (info.activeBackend === 'supabase') {
      return this.supabase.getRunById(runId);
    }
    return this.sqlite.getRunById(runId);
  }

  public async saveRun(run: PipelineRun): Promise<void> {
    await this.withLock(async () => {
      const info = await this.getStorageInfo();
      if (info.activeBackend === 'supabase') {
        await this.supabase.saveRun(run);
      } else {
        this.sqlite.saveRun(run);
      }
    });
  }

  public async getQuestions(): Promise<PublicGameQuestion[]> {
    const info = await this.getStorageInfo();
    if (info.activeBackend === 'supabase') {
      return this.supabase.getQuestions();
    }
    return this.sqlite.getQuestions();
  }

  public async getProvenanceByQuestionId(questionId: string): Promise<QuestionProvenance | null> {
    const info = await this.getStorageInfo();
    if (info.activeBackend === 'supabase') {
      return this.supabase.getProvenanceByQuestionId(questionId);
    }
    return this.sqlite.getProvenanceByQuestionId(questionId);
  }

  public async getLedger(): Promise<FactLedgerEntry[]> {
    const info = await this.getStorageInfo();
    if (info.activeBackend === 'supabase') {
      return this.supabase.getLedger();
    }
    return this.sqlite.getLedger();
  }

  public async commitApprovedBatch(candidates: CommitCandidateInput[]): Promise<CommitResult> {
    return this.withLock(async () => {
      const info = await this.getStorageInfo();
      const existingQuestions = await this.getQuestions();
      const existingLedger = await this.getLedger();

      const approvedQuestions: PublicGameQuestion[] = [];
      const ledgerEntries: FactLedgerEntry[] = [];
      const blockedItems: Array<{ discovery_id: string; question: string }> = [];
      let duplicateBlockedCount = 0;
      const workingLedger = [...existingLedger];

      for (const candidate of candidates) {
        const check = evaluateFactAgainstLedger(
          candidate.ledgerEntry.fact_statement,
          workingLedger,
          candidate.ledgerEntry.subject_entities,
        );

        if (check.classification === 'DUPLICATE') {
          duplicateBlockedCount += 1;
          blockedItems.push({
            discovery_id: candidate.ledgerEntry.discovery_id,
            question: candidate.question.question,
          });
          continue;
        }

        const normQ = normalizeFactText(candidate.question.question);
        const dupText =
          existingQuestions.some((q) => normalizeFactText(q.question) === normQ) ||
          approvedQuestions.some((q) => normalizeFactText(q.question) === normQ);
        if (dupText) {
          duplicateBlockedCount += 1;
          blockedItems.push({
            discovery_id: candidate.ledgerEntry.discovery_id,
            question: candidate.question.question,
          });
          continue;
        }

        const now = new Date().toISOString();
        const questionId = crypto.randomUUID();
        const shortHex = crypto.randomBytes(3).toString('hex').toUpperCase();
        const ledgerId = `FACT-${now.slice(0, 10).replace(/-/g, '')}-${shortHex}`;

        const finalQuestion: PublicGameQuestion = toPublicTriviaQuestion({
          id: questionId,
          category: normalizeCategory(candidate.question.category),
          subcategory: candidate.question.subcategory.trim() || 'General',
          difficulty: normalizeDifficulty(candidate.question.difficulty),
          question: candidate.question.question.trim(),
          choices: candidate.question.choices,
          correctIndex: candidate.question.correctIndex,
          explanation: candidate.question.explanation.trim(),
          tags: candidate.question.tags.slice(0, 6),
          status: 'verified',
          sourceType: 'Curated Verified Fact',
          presentation: candidate.question.presentation,
        });

        // Strict Zod validation before committing to bank
        PublicGameQuestionSchema.parse(finalQuestion);

        const finalLedger: FactLedgerEntry = {
          id: ledgerId,
          fact_statement: candidate.ledgerEntry.fact_statement.trim(),
          category: finalQuestion.category,
          subcategory: finalQuestion.subcategory,
          subject_entities: candidate.ledgerEntry.subject_entities,
          question_id: questionId,
          discovery_id: candidate.ledgerEntry.discovery_id,
          source_refs: candidate.ledgerEntry.source_refs,
          approved_at: now,
        };

        const finalProvenance: QuestionProvenance = {
          ...candidate.provenance,
          question_id: questionId,
          approved_at: now,
        };

        const normQHash = hashNormalizedText(finalQuestion.question);
        const normFHash = hashNormalizedText(finalLedger.fact_statement);

        const res =
          info.activeBackend === 'supabase'
            ? await this.supabase.commitAtomic(
                finalQuestion,
                normQHash,
                finalLedger,
                normFHash,
                finalProvenance,
                now,
              )
            : this.sqlite.commitAtomic(
                finalQuestion,
                normQHash,
                finalLedger,
                normFHash,
                finalProvenance,
                now,
              );

        if (!res.committed) {
          duplicateBlockedCount += 1;
          blockedItems.push({
            discovery_id: candidate.ledgerEntry.discovery_id,
            question: candidate.question.question,
          });
          continue;
        }

        workingLedger.unshift(finalLedger);
        approvedQuestions.push(finalQuestion);
        ledgerEntries.push(finalLedger);
      }

      return {
        approvedQuestions,
        ledgerEntries,
        duplicateBlockedCount,
        blockedItems,
      };
    });
  }

  public async importGameQuestions(rawPayload: unknown): Promise<{
    importedQuestions: PublicGameQuestion[];
    skippedDuplicates: number;
    invalidCount: number;
  }> {
    let rawItems: unknown[] = [];
    if (Array.isArray(rawPayload)) {
      rawItems = rawPayload;
    } else if (
      rawPayload &&
      typeof rawPayload === 'object' &&
      Array.isArray((rawPayload as { questions?: unknown }).questions)
    ) {
      rawItems = (rawPayload as { questions: unknown[] }).questions;
    } else {
      throw new Error('JSON must be a root-level array of questions or { "questions": [...] }.');
    }

    return this.withLock(async () => {
      const info = await this.getStorageInfo();
      const existingQuestions = await this.getQuestions();
      const existingNorms = new Set(existingQuestions.map((q) => normalizeFactText(q.question)));

      const importedQuestions: PublicGameQuestion[] = [];
      let skippedDuplicates = 0;
      let invalidCount = 0;

      for (const item of rawItems) {
        if (!item || typeof item !== 'object') {
          invalidCount += 1;
          continue;
        }
        const obj = item as Record<string, unknown>;
        const questionText = typeof obj.question === 'string' ? obj.question.trim() : '';
        const rawChoices = Array.isArray(obj.choices)
          ? obj.choices.map((c) => (typeof c === 'string' ? c.trim() : '')).filter(Boolean)
          : [];
        const rawIdx = obj.correctIndex !== undefined ? obj.correctIndex : obj.correct_index;
        const idxNum = Number(rawIdx);
        const rawCat = typeof obj.category === 'string' ? obj.category.trim() : '';

        if (
          !questionText ||
          rawChoices.length !== 4 ||
          !Number.isInteger(idxNum) ||
          idxNum < 0 ||
          idxNum > 3 ||
          !rawCat
        ) {
          invalidCount += 1;
          continue;
        }

        const normQ = normalizeFactText(questionText);
        if (existingNorms.has(normQ)) {
          skippedDuplicates += 1;
          continue;
        }
        existingNorms.add(normQ);

        const category = normalizeCategory(rawCat, 'History');
        const difficulty = normalizeDifficulty(obj.difficulty);
        const explanation =
          typeof obj.explanation === 'string' && obj.explanation.trim()
            ? obj.explanation.trim()
            : `Correct answer: ${rawChoices[idxNum]}.`;

        const questionId = crypto.randomUUID();
        const now = new Date().toISOString();
        const shortHex = crypto.randomBytes(3).toString('hex').toUpperCase();
        const ledgerId = `FACT-${now.slice(0, 10).replace(/-/g, '')}-${shortHex}`;

        const finalQuestion: PublicGameQuestion = {
          id: questionId,
          category,
          subcategory:
            typeof obj.subcategory === 'string' && obj.subcategory.trim()
              ? obj.subcategory.trim()
              : 'General',
          difficulty,
          question: questionText,
          choices: [rawChoices[0], rawChoices[1], rawChoices[2], rawChoices[3]],
          correctIndex: idxNum as 0 | 1 | 2 | 3,
          explanation,
          tags: Array.isArray(obj.tags)
            ? obj.tags.map((t) => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 6)
            : [],
          status: 'verified',
          sourceType: 'Curated Verified Fact',
          presentation: normalizePresentation(obj.presentation, questionText, explanation),
        };

        const ledgerEntry: FactLedgerEntry = {
          id: ledgerId,
          fact_statement: explanation,
          category,
          subcategory: finalQuestion.subcategory,
          subject_entities: [],
          question_id: questionId,
          discovery_id: typeof obj.id === 'string' ? `IMPORT:${obj.id}` : 'IMPORTED',
          source_refs: [],
          approved_at: now,
        };

        const res =
          info.activeBackend === 'supabase'
            ? await this.supabase.commitAtomic(
                finalQuestion,
                hashNormalizedText(finalQuestion.question),
                ledgerEntry,
                hashNormalizedText(ledgerEntry.fact_statement),
                null,
                now,
              )
            : this.sqlite.commitAtomic(
                finalQuestion,
                hashNormalizedText(finalQuestion.question),
                ledgerEntry,
                hashNormalizedText(ledgerEntry.fact_statement),
                null,
                now,
              );

        if (res.committed) {
          importedQuestions.push(finalQuestion);
        } else {
          skippedDuplicates += 1;
        }
      }

      return { importedQuestions, skippedDuplicates, invalidCount };
    });
  }

  public getPromptHistory(stage: StageNumber): StagePromptVersion[] {
    return this.sqlite.getPromptHistory(stage);
  }

  public savePromptVersion(
    stage: StageNumber,
    content: string,
    hash: string,
    note?: string,
  ): StagePromptVersion {
    return this.sqlite.savePromptVersion(stage, content, hash, note);
  }

  public recordModelRequest(
    record: Omit<ModelRequestRecord, 'id' | 'created_at'>,
  ): ModelRequestRecord {
    return this.sqlite.recordModelRequest(record);
  }

  public getModelRequests(limit = 50): ModelRequestRecord[] {
    return this.sqlite.getModelRequests(limit);
  }

  public createBackupFile(): string {
    return this.sqlite.createBackupFile();
  }
}

export const engineStore = new EngineStore();

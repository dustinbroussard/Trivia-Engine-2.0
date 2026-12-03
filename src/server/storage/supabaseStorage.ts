import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  FactLedgerEntry,
  PipelineRun,
  PublicGameQuestion,
  QuestionProvenance,
} from '../../shared/types.ts';
import { getServerSecrets } from '../config.ts';

export class SupabaseEngineStorage {
  private cachedUrl = '';
  private cachedKey = '';
  private client: SupabaseClient | null = null;

  private getClient(): SupabaseClient | null {
    const { supabaseUrl, supabaseServiceRoleKey } = getServerSecrets();
    if (!supabaseUrl || !supabaseServiceRoleKey) {
      return null;
    }
    if (!this.client || this.cachedUrl !== supabaseUrl || this.cachedKey !== supabaseServiceRoleKey) {
      this.client = createClient(supabaseUrl, supabaseServiceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      this.cachedUrl = supabaseUrl;
      this.cachedKey = supabaseServiceRoleKey;
    }
    return this.client;
  }

  public isConfigured(): boolean {
    const { supabaseUrl, supabaseServiceRoleKey } = getServerSecrets();
    return Boolean(supabaseUrl && supabaseServiceRoleKey);
  }

  public async probeReady(): Promise<{ ready: boolean; note?: string }> {
    const client = this.getClient();
    if (!client) {
      return { ready: false, note: 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY not configured.' };
    }
    try {
      const { error } = await client
        .from('engine_approved_questions')
        .select('id', { count: 'exact', head: true });
      if (error) {
        return {
          ready: false,
          note: `Supabase tables not ready (${error.message}). Run supabase/migrations/20261203000001_trivia_engine_tables.sql manually.`,
        };
      }
      return { ready: true };
    } catch (err) {
      return {
        ready: false,
        note: err instanceof Error ? err.message : 'Unable to reach Supabase.',
      };
    }
  }

  public async getRuns(): Promise<PipelineRun[]> {
    const client = this.getClient();
    if (!client) return [];
    const { data, error } = await client
      .from('engine_runs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);
    if (error || !data) {
      throw new Error(error?.message || 'Failed to load runs from Supabase.');
    }
    return data.map((row) => ({
      run_id: row.run_id,
      created_at: row.created_at,
      completed_at: row.completed_at ?? undefined,
      status: row.status,
      runtime_mode: row.runtime_mode,
      storage_backend: 'supabase',
      config: row.config,
      prompt_versions: row.prompt_versions,
      provider_activity: row.provider_activity,
      current_stage: row.current_stage,
      stage_status: row.stage_status,
      stage_outputs: row.stage_outputs,
      internal_summary: row.internal_summary,
      internal_rejections: row.internal_rejections ?? [],
      error: row.error ?? undefined,
    })) as PipelineRun[];
  }

  public async getRunById(runId: string): Promise<PipelineRun | null> {
    const client = this.getClient();
    if (!client) return null;
    const { data, error } = await client
      .from('engine_runs')
      .select('*')
      .eq('run_id', runId)
      .maybeSingle();
    if (error || !data) return null;
    return {
      run_id: data.run_id,
      created_at: data.created_at,
      completed_at: data.completed_at ?? undefined,
      status: data.status,
      runtime_mode: data.runtime_mode,
      storage_backend: 'supabase',
      config: data.config,
      prompt_versions: data.prompt_versions,
      provider_activity: data.provider_activity,
      current_stage: data.current_stage,
      stage_status: data.stage_status,
      stage_outputs: data.stage_outputs,
      internal_summary: data.internal_summary,
      internal_rejections: data.internal_rejections ?? [],
      error: data.error ?? undefined,
    } as PipelineRun;
  }

  public async saveRun(run: PipelineRun): Promise<void> {
    const client = this.getClient();
    if (!client) return;
    const { error } = await client.from('engine_runs').upsert({
      run_id: run.run_id,
      created_at: run.created_at,
      completed_at: run.completed_at ?? null,
      status: run.status,
      runtime_mode: run.runtime_mode,
      storage_backend: 'supabase',
      config: run.config,
      stage_models: run.config.stage_models,
      prompt_versions: run.prompt_versions,
      provider_activity: run.provider_activity,
      current_stage: run.current_stage,
      stage_status: run.stage_status,
      stage_outputs: run.stage_outputs,
      internal_summary: run.internal_summary,
      internal_rejections: run.internal_rejections,
      error: run.error ?? null,
    });
    if (error) {
      throw new Error(`Supabase saveRun failed: ${error.message}`);
    }
  }

  public async getQuestions(): Promise<PublicGameQuestion[]> {
    const client = this.getClient();
    if (!client) return [];
    const { data, error } = await client
      .from('engine_approved_questions')
      .select('id, category, subcategory, difficulty, question, choices, correct_index, explanation, tags, status, source_type, presentation')
      .order('approved_at', { ascending: false });
    if (error || !data) {
      throw new Error(error?.message || 'Failed to read approved questions from Supabase.');
    }
    return data.map((row) => ({
      id: row.id,
      category: row.category,
      subcategory: row.subcategory,
      difficulty: row.difficulty,
      question: row.question,
      choices: row.choices,
      correctIndex: row.correct_index,
      explanation: row.explanation,
      tags: row.tags ?? [],
      status: 'verified',
      sourceType: 'Curated Verified Fact',
      presentation: row.presentation,
    })) as PublicGameQuestion[];
  }

  public async getProvenanceByQuestionId(questionId: string): Promise<QuestionProvenance | null> {
    const client = this.getClient();
    if (!client) return null;
    const { data, error } = await client
      .from('engine_approved_questions')
      .select('provenance')
      .eq('id', questionId)
      .maybeSingle();
    if (error || !data?.provenance) return null;
    return data.provenance as QuestionProvenance;
  }

  public async getLedger(): Promise<FactLedgerEntry[]> {
    const client = this.getClient();
    if (!client) return [];
    const { data, error } = await client
      .from('engine_fact_ledger')
      .select('*')
      .order('approved_at', { ascending: false });
    if (error || !data) {
      throw new Error(error?.message || 'Failed to read fact ledger from Supabase.');
    }
    return data.map((row) => ({
      id: row.id,
      fact_statement: row.fact_statement,
      category: row.category,
      subcategory: row.subcategory,
      subject_entities: row.subject_entities ?? [],
      question_id: row.question_id,
      discovery_id: row.discovery_id ?? '',
      source_refs: row.source_refs ?? [],
      approved_at: row.approved_at,
    })) as FactLedgerEntry[];
  }

  public async commitAtomic(
    question: PublicGameQuestion,
    normalizedQuestionHash: string,
    ledgerEntry: FactLedgerEntry,
    normalizedFactHash: string,
    provenance: QuestionProvenance | null,
    approvedAt: string,
  ): Promise<{ committed: boolean; reason?: string }> {
    const client = this.getClient();
    if (!client) throw new Error('Supabase is not configured.');

    const { data, error } = await client.rpc('commit_approved_question', {
      p_question_id: question.id,
      p_category: question.category,
      p_subcategory: question.subcategory,
      p_difficulty: question.difficulty,
      p_question: question.question,
      p_normalized_question_hash: normalizedQuestionHash,
      p_choices: question.choices,
      p_correct_index: question.correctIndex,
      p_explanation: question.explanation,
      p_tags: question.tags,
      p_presentation: question.presentation,
      p_provenance: provenance ?? {},
      p_ledger_id: ledgerEntry.id,
      p_fact_statement: ledgerEntry.fact_statement,
      p_normalized_fact_hash: normalizedFactHash,
      p_subject_entities: ledgerEntry.subject_entities,
      p_discovery_id: ledgerEntry.discovery_id,
      p_source_refs: ledgerEntry.source_refs,
      p_approved_at: approvedAt,
    });

    if (error) {
      throw new Error(`Supabase atomic commit failed: ${error.message}`);
    }

    const res = data as { committed?: boolean; reason?: string } | null;
    return {
      committed: Boolean(res?.committed),
      reason: res?.reason,
    };
  }
}

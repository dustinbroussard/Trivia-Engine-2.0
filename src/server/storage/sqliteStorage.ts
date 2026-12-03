import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type {
  EngineSettings,
  FactLedgerEntry,
  ModelRequestRecord,
  PipelineRun,
  PublicGameQuestion,
  QuestionProvenance,
  SchedulerState,
  StageNumber,
  StagePromptVersion,
} from '../../shared/types.ts';
import { DATA_DIR, ENGINE_SQLITE_PATH } from '../config.ts';

export class SqliteEngineStorage {
  private db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string = ENGINE_SQLITE_PATH) {
    this.dbPath = path.resolve(dbPath);
    const parent = path.dirname(this.dbPath);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS engine_runs (
        run_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        completed_at TEXT,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sqlite_runs_created ON engine_runs (created_at DESC);

      CREATE TABLE IF NOT EXISTS engine_approved_questions (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        subcategory TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        question TEXT NOT NULL,
        normalized_question_hash TEXT NOT NULL UNIQUE,
        payload_json TEXT NOT NULL,
        provenance_json TEXT,
        approved_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sqlite_questions_cat ON engine_approved_questions (category, difficulty);

      CREATE TABLE IF NOT EXISTS engine_fact_ledger (
        id TEXT PRIMARY KEY,
        fact_statement TEXT NOT NULL,
        normalized_fact_hash TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL,
        subcategory TEXT NOT NULL,
        subject_entities_json TEXT NOT NULL,
        question_id TEXT NOT NULL,
        discovery_id TEXT NOT NULL,
        source_refs_json TEXT NOT NULL,
        approved_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sqlite_ledger_cat ON engine_fact_ledger (category);

      CREATE TABLE IF NOT EXISTS prompt_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stage INTEGER NOT NULL,
        version INTEGER NOT NULL,
        hash TEXT NOT NULL,
        content TEXT NOT NULL,
        note TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(stage, version)
      );

      CREATE TABLE IF NOT EXISTS model_requests (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        run_id TEXT,
        stage INTEGER,
        model TEXT NOT NULL,
        is_free INTEGER NOT NULL,
        interaction_method TEXT NOT NULL,
        status TEXT NOT NULL,
        latency_ms INTEGER NOT NULL,
        prompt_tokens INTEGER,
        completion_tokens INTEGER,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sqlite_model_req_created ON model_requests (created_at DESC);

      CREATE TABLE IF NOT EXISTS engine_kv (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  public getKv<T>(key: string): T | null {
    const row = this.db
      .prepare('SELECT value_json FROM engine_kv WHERE key = ?')
      .get(key) as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  public setKv(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO engine_kv (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), new Date().toISOString());
  }

  public getSettings(): EngineSettings | null {
    return this.getKv<EngineSettings>('settings');
  }

  public saveSettings(settings: EngineSettings): void {
    this.setKv('settings', settings);
  }

  public getScheduler(): SchedulerState | null {
    return this.getKv<SchedulerState>('scheduler');
  }

  public saveScheduler(state: SchedulerState): void {
    this.setKv('scheduler', state);
  }

  public getRuns(): PipelineRun[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM engine_runs ORDER BY created_at DESC LIMIT 50')
      .all() as Array<{ payload_json: string }>;
    const runs: PipelineRun[] = [];
    for (const row of rows) {
      try {
        runs.push(JSON.parse(row.payload_json) as PipelineRun);
      } catch {
        // Ignore corrupted row
      }
    }
    return runs;
  }

  public getRunById(runId: string): PipelineRun | null {
    const row = this.db
      .prepare('SELECT payload_json FROM engine_runs WHERE run_id = ?')
      .get(runId) as { payload_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json) as PipelineRun;
    } catch {
      return null;
    }
  }

  public saveRun(run: PipelineRun): void {
    this.db
      .prepare(
        `INSERT INTO engine_runs (run_id, created_at, completed_at, status, payload_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           completed_at = excluded.completed_at,
           status = excluded.status,
           payload_json = excluded.payload_json`,
      )
      .run(
        run.run_id,
        run.created_at,
        run.completed_at ?? null,
        run.status,
        JSON.stringify(run),
      );
  }

  public getQuestions(): PublicGameQuestion[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM engine_approved_questions ORDER BY approved_at DESC')
      .all() as Array<{ payload_json: string }>;
    const out: PublicGameQuestion[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.payload_json) as PublicGameQuestion);
      } catch {
        // Ignore corrupted row
      }
    }
    return out;
  }

  public getProvenanceByQuestionId(questionId: string): QuestionProvenance | null {
    const row = this.db
      .prepare('SELECT provenance_json FROM engine_approved_questions WHERE id = ?')
      .get(questionId) as { provenance_json: string | null } | undefined;
    if (!row?.provenance_json) return null;
    try {
      return JSON.parse(row.provenance_json) as QuestionProvenance;
    } catch {
      return null;
    }
  }

  public getLedger(): FactLedgerEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM engine_fact_ledger ORDER BY approved_at DESC')
      .all() as Array<{
      id: string;
      fact_statement: string;
      category: string;
      subcategory: string;
      subject_entities_json: string;
      question_id: string;
      discovery_id: string;
      source_refs_json: string;
      approved_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      fact_statement: r.fact_statement,
      category: r.category as FactLedgerEntry['category'],
      subcategory: r.subcategory,
      subject_entities: JSON.parse(r.subject_entities_json || '[]') as string[],
      question_id: r.question_id,
      discovery_id: r.discovery_id,
      source_refs: JSON.parse(r.source_refs_json || '[]') as string[],
      approved_at: r.approved_at,
    }));
  }

  public commitAtomic(
    question: PublicGameQuestion,
    normalizedQuestionHash: string,
    ledgerEntry: FactLedgerEntry,
    normalizedFactHash: string,
    provenance: QuestionProvenance | null,
    approvedAt: string,
  ): { committed: boolean; reason?: string } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const dupFact = this.db
        .prepare('SELECT 1 FROM engine_fact_ledger WHERE normalized_fact_hash = ?')
        .get(normalizedFactHash);
      const dupQuestion = this.db
        .prepare('SELECT 1 FROM engine_approved_questions WHERE normalized_question_hash = ?')
        .get(normalizedQuestionHash);

      if (dupFact || dupQuestion) {
        this.db.exec('ROLLBACK');
        return { committed: false, reason: 'duplicate' };
      }

      this.db
        .prepare(
          `INSERT INTO engine_approved_questions (
             id, category, subcategory, difficulty, question, normalized_question_hash,
             payload_json, provenance_json, approved_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          question.id,
          question.category,
          question.subcategory,
          question.difficulty,
          question.question,
          normalizedQuestionHash,
          JSON.stringify(question),
          provenance ? JSON.stringify(provenance) : null,
          approvedAt,
        );

      this.db
        .prepare(
          `INSERT INTO engine_fact_ledger (
             id, fact_statement, normalized_fact_hash, category, subcategory,
             subject_entities_json, question_id, discovery_id, source_refs_json, approved_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ledgerEntry.id,
          ledgerEntry.fact_statement,
          normalizedFactHash,
          ledgerEntry.category,
          ledgerEntry.subcategory,
          JSON.stringify(ledgerEntry.subject_entities),
          ledgerEntry.question_id,
          ledgerEntry.discovery_id,
          JSON.stringify(ledgerEntry.source_refs),
          ledgerEntry.approved_at,
        );

      this.db.exec('COMMIT');
      return { committed: true };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public getPromptHistory(stage: StageNumber): StagePromptVersion[] {
    const rows = this.db
      .prepare(
        'SELECT version, hash, content, note, updated_at FROM prompt_versions WHERE stage = ? ORDER BY version DESC',
      )
      .all(stage) as Array<{
      version: number;
      hash: string;
      content: string;
      note: string | null;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      version: r.version,
      hash: r.hash,
      content: r.content,
      note: r.note ?? undefined,
      updated_at: r.updated_at,
    }));
  }

  public savePromptVersion(
    stage: StageNumber,
    content: string,
    hash: string,
    note?: string,
  ): StagePromptVersion {
    const latest = this.db
      .prepare(
        'SELECT version, hash, content, note, updated_at FROM prompt_versions WHERE stage = ? ORDER BY version DESC LIMIT 1',
      )
      .get(stage) as
      | { version: number; hash: string; content: string; note: string | null; updated_at: string }
      | undefined;

    if (latest && latest.hash === hash) {
      return {
        version: latest.version,
        hash: latest.hash,
        content: latest.content,
        note: latest.note ?? undefined,
        updated_at: latest.updated_at,
      };
    }

    const nextVersion = (latest?.version ?? 0) + 1;
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO prompt_versions (stage, version, hash, content, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(stage, nextVersion, hash, content, note ?? null, updatedAt);

    return {
      version: nextVersion,
      hash,
      content,
      note,
      updated_at: updatedAt,
    };
  }

  public recordModelRequest(record: Omit<ModelRequestRecord, 'id' | 'created_at'>): ModelRequestRecord {
    const entry: ModelRequestRecord = {
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
      ...record,
    };
    this.db
      .prepare(
        `INSERT INTO model_requests (
           id, created_at, run_id, stage, model, is_free, interaction_method,
           status, latency_ms, prompt_tokens, completion_tokens, error
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.created_at,
        entry.run_id ?? null,
        entry.stage ?? null,
        entry.model,
        entry.is_free ? 1 : 0,
        entry.interaction_method,
        entry.status,
        entry.latency_ms,
        entry.prompt_tokens ?? null,
        entry.completion_tokens ?? null,
        entry.error ?? null,
      );
    return entry;
  }

  public getModelRequests(limit = 50): ModelRequestRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM model_requests ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<{
      id: string;
      created_at: string;
      run_id: string | null;
      stage: number | null;
      model: string;
      is_free: number;
      interaction_method: ModelRequestRecord['interaction_method'];
      status: ModelRequestRecord['status'];
      latency_ms: number;
      prompt_tokens: number | null;
      completion_tokens: number | null;
      error: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      created_at: r.created_at,
      run_id: r.run_id ?? undefined,
      stage: (r.stage ?? undefined) as StageNumber | undefined,
      model: r.model,
      is_free: Boolean(r.is_free),
      interaction_method: r.interaction_method,
      status: r.status,
      latency_ms: r.latency_ms,
      prompt_tokens: r.prompt_tokens ?? undefined,
      completion_tokens: r.completion_tokens ?? undefined,
      error: r.error ?? undefined,
    }));
  }

  public createBackupFile(): string {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(DATA_DIR, `engine-backup-${stamp}.sqlite`);
    fs.copyFileSync(this.dbPath, backupPath);
    return backupPath;
  }

  public close(): void {
    this.db.close();
  }
}

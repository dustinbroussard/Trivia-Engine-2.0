-- Trivia Engine 2.0 — Dedicated Engine Schema Migration
-- IMPORTANT:
--   * Does NOT modify or touch any existing public.questions game table.
--   * Does NOT delete existing game records.
--   * Review this SQL before applying manually to your Supabase project.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Pipeline execution runs
CREATE TABLE IF NOT EXISTS public.engine_runs (
  run_id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'failed', 'cancelled')),
  runtime_mode TEXT NOT NULL DEFAULT 'local',
  storage_backend TEXT NOT NULL DEFAULT 'supabase',
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  stage_models JSONB NOT NULL DEFAULT '{}'::jsonb,
  prompt_versions JSONB NOT NULL DEFAULT '{}'::jsonb,
  provider_activity JSONB NOT NULL DEFAULT '{}'::jsonb,
  current_stage SMALLINT NOT NULL DEFAULT 1,
  stage_status JSONB NOT NULL DEFAULT '{}'::jsonb,
  stage_outputs JSONB NOT NULL DEFAULT '{}'::jsonb,
  internal_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  internal_rejections JSONB NOT NULL DEFAULT '[]'::jsonb,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_engine_runs_created_at ON public.engine_runs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_engine_runs_status ON public.engine_runs (status);

-- 2. Stage 1 & Stage 2 discoveries
CREATE TABLE IF NOT EXISTS public.engine_discoveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id TEXT NOT NULL REFERENCES public.engine_runs(run_id) ON DELETE CASCADE,
  discovery_id TEXT NOT NULL,
  stage SMALLINT NOT NULL CHECK (stage IN (1, 2)),
  status TEXT NOT NULL CHECK (status IN ('candidate', 'accepted', 'discarded')),
  category TEXT NOT NULL,
  subcategory TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  factual_statement TEXT NOT NULL,
  ledger_match TEXT NOT NULL DEFAULT 'NOVEL',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, discovery_id, stage)
);

CREATE INDEX IF NOT EXISTS idx_engine_discoveries_run ON public.engine_discoveries (run_id, stage);
CREATE INDEX IF NOT EXISTS idx_engine_discoveries_cat ON public.engine_discoveries (category);

-- 3. Retrieved & inspected research sources
CREATE TABLE IF NOT EXISTS public.engine_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id TEXT REFERENCES public.engine_runs(run_id) ON DELETE SET NULL,
  discovery_id TEXT,
  canonical_url TEXT NOT NULL,
  url TEXT NOT NULL,
  domain TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  published_at TEXT,
  retrieved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  http_status INTEGER,
  content_hash TEXT,
  providers TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  inspection_status TEXT NOT NULL DEFAULT 'discovered',
  excerpt TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_engine_sources_canonical_url ON public.engine_sources (canonical_url);
CREATE INDEX IF NOT EXISTS idx_engine_sources_run ON public.engine_sources (run_id);

-- 4. Stage 3, 4, 5 question candidates
CREATE TABLE IF NOT EXISTS public.engine_question_candidates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id TEXT NOT NULL REFERENCES public.engine_runs(run_id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  discovery_id TEXT NOT NULL,
  stage SMALLINT NOT NULL CHECK (stage IN (3, 4, 5)),
  category TEXT NOT NULL,
  subcategory TEXT NOT NULL,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, draft_id, stage)
);

CREATE INDEX IF NOT EXISTS idx_engine_candidates_run ON public.engine_question_candidates (run_id, stage);

-- 5. Stage 4 & Stage 6 editorial/audit reviews
CREATE TABLE IF NOT EXISTS public.engine_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id TEXT NOT NULL REFERENCES public.engine_runs(run_id) ON DELETE CASCADE,
  stage SMALLINT NOT NULL CHECK (stage IN (2, 4, 6)),
  item_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_engine_reviews_run ON public.engine_reviews (run_id, stage);

-- 6. Engine finally approved game-ready questions (separate from public.questions)
CREATE TABLE IF NOT EXISTS public.engine_approved_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL CHECK (category IN ('History', 'Science', 'Pop Culture', 'Art & Music', 'Sports', 'Technology')),
  subcategory TEXT NOT NULL,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  question TEXT NOT NULL,
  normalized_question_hash TEXT NOT NULL UNIQUE,
  choices JSONB NOT NULL,
  correct_index SMALLINT NOT NULL CHECK (correct_index BETWEEN 0 AND 3),
  explanation TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  status TEXT NOT NULL DEFAULT 'verified' CHECK (status = 'verified'),
  source_type TEXT NOT NULL DEFAULT 'Curated Verified Fact',
  presentation JSONB NOT NULL,
  provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_engine_approved_cat ON public.engine_approved_questions (category, difficulty);

-- 7. Permanent Fact-Usage Ledger (uniqueness enforced on normalized fact hash)
CREATE TABLE IF NOT EXISTS public.engine_fact_ledger (
  id TEXT PRIMARY KEY,
  fact_statement TEXT NOT NULL,
  normalized_fact_hash TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL CHECK (category IN ('History', 'Science', 'Pop Culture', 'Art & Music', 'Sports', 'Technology')),
  subcategory TEXT NOT NULL,
  subject_entities TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  discovery_id TEXT NOT NULL DEFAULT '',
  question_id UUID NOT NULL REFERENCES public.engine_approved_questions(id) ON DELETE RESTRICT,
  source_refs TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_engine_ledger_cat ON public.engine_fact_ledger (category);
CREATE INDEX IF NOT EXISTS idx_engine_ledger_question ON public.engine_fact_ledger (question_id);

-- 8. Atomic transactional commit function (saves approved question + ledger entry together)
CREATE OR REPLACE FUNCTION public.commit_approved_question(
  p_question_id UUID,
  p_category TEXT,
  p_subcategory TEXT,
  p_difficulty TEXT,
  p_question TEXT,
  p_normalized_question_hash TEXT,
  p_choices JSONB,
  p_correct_index SMALLINT,
  p_explanation TEXT,
  p_tags TEXT[],
  p_presentation JSONB,
  p_provenance JSONB,
  p_ledger_id TEXT,
  p_fact_statement TEXT,
  p_normalized_fact_hash TEXT,
  p_subject_entities TEXT[],
  p_discovery_id TEXT,
  p_source_refs TEXT[],
  p_approved_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.engine_fact_ledger WHERE normalized_fact_hash = p_normalized_fact_hash
  ) OR EXISTS (
    SELECT 1 FROM public.engine_approved_questions WHERE normalized_question_hash = p_normalized_question_hash
  ) THEN
    RETURN jsonb_build_object('committed', false, 'reason', 'duplicate');
  END IF;

  INSERT INTO public.engine_approved_questions (
    id, category, subcategory, difficulty, question, normalized_question_hash,
    choices, correct_index, explanation, tags, status, source_type,
    presentation, provenance, approved_at
  ) VALUES (
    p_question_id, p_category, p_subcategory, p_difficulty, p_question, p_normalized_question_hash,
    p_choices, p_correct_index, p_explanation, p_tags, 'verified', 'Curated Verified Fact',
    p_presentation, p_provenance, p_approved_at
  );

  INSERT INTO public.engine_fact_ledger (
    id, fact_statement, normalized_fact_hash, category, subcategory,
    subject_entities, discovery_id, question_id, source_refs, approved_at
  ) VALUES (
    p_ledger_id, p_fact_statement, p_normalized_fact_hash, p_category, p_subcategory,
    p_subject_entities, p_discovery_id, p_question_id, p_source_refs, p_approved_at
  );

  RETURN jsonb_build_object('committed', true, 'question_id', p_question_id, 'ledger_id', p_ledger_id);
END;
$$;

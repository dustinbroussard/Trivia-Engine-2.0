# Data Model & Storage Backends

Trivia Engine 2.0 supports seamless local operation via SQLite (`./data/engine.sqlite` + `./data/search-cache.sqlite`) and optional Supabase Postgres persistence (`STORAGE_BACKEND=auto | sqlite | supabase`).

## Tables

| Table | Purpose |
|---|---|
| `engine_runs` | Full 6-stage run state, models used, prompt versions stamped, provider activity, and internal metrics |
| `engine_approved_questions` | Approved Part 9 trivia questions (`id`, `normalized_question_hash` unique constraint, `payload_json`, `provenance_json`) |
| `engine_fact_ledger` | Permanent Fact-Usage Ledger preventing reuse of verified claims (`normalized_fact_hash` unique constraint, `subject_entities`, `question_id`, `source_refs`) |
| `prompt_versions` (SQLite) | Immutable edit/restore history for `server/prompts/stage-01-*.md` ... `stage-06-*.md` |
| `model_requests` (SQLite) | Latency, token usage, interaction method (`native_tools`, `structured_json`, `direct_json`), and `blocked_paid` audit log |
| `search_cache` / `page_cache` / `provider_usage` (`search-cache.sqlite`) | Persistent web-search cache, retrieved webpage text cache, and provider quota counters |

## Atomic Stage 6 Commit

Questions enter the approved bank and permanent fact-usage ledger **only** when Stage 6 passes Factual Regression, Comedy, and Duplication audits:
- **SQLite**: Executed inside a single `BEGIN IMMEDIATE ... COMMIT` transaction (`SqliteEngineStorage.commitAtomic`).
- **Supabase**: Executed via the atomic PostgreSQL RPC `commit_approved_question(...)` defined in `supabase/migrations/20261203000001_trivia_engine_tables.sql`.

## Isolation from Existing Game Tables

The generated Supabase migration creates strictly scoped `engine_*` tables and **never modifies or depends on `public.questions`**.

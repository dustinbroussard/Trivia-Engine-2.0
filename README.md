# Trivia Engine 2.0

Automated six-stage trivia research, verification, question development, styling, and quality-control system designed for **near-zero operating cost**, **factual rigor**, and **local Linux + cloud exportability**.

## Highlights

- **Six-Stage Editorial Pipeline**:
  1. **Discovery Researcher** (`server/prompts/stage-01-discovery.md`)
  2. **Independent Research Verifier** (`server/prompts/stage-02-verification.md`, Zero Material Doubt rule)
  3. **Question Writer** (`server/prompts/stage-03-question-writer.md`)
  4. **Adversarial Question Editor** (`server/prompts/stage-04-question-editor.md`, bounded `REVISE` retries)
  5. **Styling & Humor Specialist** (`server/prompts/stage-05-styling-humor.md`)
  6. **Final Verification, Comedy Audit & Duplication Check** (`server/prompts/stage-06-final-audit.md`)
- **OpenRouter Zero-Cost Guard**: Strictly routes inference through OpenRouter (`openrouter/free` and `:free` models by default). Blocks paid models pre-flight unless `ALLOW_PAID_MODELS=true` and `FREE_MODELS_ONLY=false`.
- **Dual Research Invocation**: Supports **Method A (native OpenAI tool calling)** and **Method B (structured JSON research requests)** so free models with or without native tool calling can run web research.
- **Multi-Provider Free Search & MCP**: `free-search-mcp` (local MCP), `searxng-mcp` (local MCP), `exa-mcp` (hosted MCP at `https://mcp.exa.ai/mcp`), and `tavily` (REST fallback with 1,000 monthly free credits), backed by a persistent SQLite cache (`./data/search-cache.sqlite`).
- **Dual Storage Backend**: Local SQLite (`./data/engine.sqlite` via Node 22 `node:sqlite`) by default, with optional Supabase Postgres persistence using dedicated `engine_*` tables (`supabase/migrations/20261203000001_trivia_engine_tables.sql`).
- **Part 9 Game Export & Fact-Usage Ledger**: Exports a clean root-level JSON array matching the 6 official categories (`History`, `Science`, `Pop Culture`, `Art & Music`, `Sports`, `Technology`) and prevents repeated trivia facts via an immutable ledger.

## Quick Start (Linux / Pop!_OS)

Requirements: **Node.js 22.18+** (built-in TypeScript type stripping and `node:sqlite`).

```bash
cp .env.example .env
# Add OPENROUTER_API_KEY (and optional local MCP / Supabase / Tavily vars) in .env
npm install
chmod +x scripts/*.sh
./scripts/check-local-services.sh
./scripts/start-local.sh
```

Open `http://localhost:3000`.

## Preview Mode vs. Local Mode

- **`APP_RUNTIME_MODE=preview`** (default in AI Studio): Skips loopback MCP servers (`127.0.0.1` / `localhost`) cleanly and reports them as `Unavailable` without faking connections. Hosted `exa-mcp` and optional `tavily` remain available.
- **`APP_RUNTIME_MODE=local`**: Enables local Streamable HTTP MCP search servers (`free-search-mcp` and `searxng-mcp`) alongside hosted providers.

## Documentation

- [Local Linux & Pop!_OS Setup Guide](docs/LOCAL_SETUP.md)
- [Search Providers & MCP Architecture](docs/SEARCH_PROVIDERS.md)
- [Data Model & Supabase Migration](docs/DATA_MODEL.md)
- [Game Export JSON Contract](docs/GAME_EXPORT_FORMAT.md)

## Verification

```bash
npm test
npm run lint
npm run build
```

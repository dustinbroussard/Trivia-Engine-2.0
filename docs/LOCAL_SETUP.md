# Local Setup Guide (Linux / Pop!_OS)

This guide covers running **Trivia Engine 2.0** locally on Pop!_OS / Ubuntu / Debian with local zero-cost MCP search servers and optional Supabase persistence.

## 1. Prerequisites

- **Node.js >= 22.0.0** (required for native `node:sqlite`)
- **Docker** (optional, for running local `searxng` / `searxng-mcp`)
- **OpenRouter API Key** (free account works with `openrouter/free` and `:free` models)

Check your Node version:

```bash
node -v
```

## 2. Environment Configuration

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Minimum recommended `.env` for zero-cost local execution:

```env
APP_RUNTIME_MODE=local
OPENROUTER_API_KEY=sk-or-v1-...
OPENROUTER_MODEL=openrouter/free
FREE_MODELS_ONLY=true
ALLOW_PAID_MODELS=false
ALLOW_PAID_SEARCH=false

STORAGE_BACKEND=auto

# Local MCP services (when running locally)
FREE_SEARCH_MCP_URL=http://127.0.0.1:3456/mcp
SEARXNG_MCP_URL=http://127.0.0.1:8081/mcp

# Hosted MCP fallback
EXA_MCP_URL=https://mcp.exa.ai/mcp
```

Never place secret keys in `VITE_*` variables. All API keys stay strictly on the Express backend.

## 3. Running Local Free Search MCP (`free-search-mcp`)

Install or run a Streamable HTTP MCP endpoint for `free-search-mcp` on `http://127.0.0.1:3456/mcp`:

```bash
npx -y free-search-mcp --transport streamable-http --port 3456
```

Security note: `Trivia Engine 2.0` explicitly filters out shell/command execution tools (such as `exec`, `shell`, or `bash`) discovered on external MCP servers so language models can only call web-search and webpage-fetch tools.

## 4. Running Local SearXNG + `searxng-mcp`

1. Run SearXNG in Docker (JSON API enabled):

```bash
docker run -d --name searxng -p 8080:8080 \
  -e SEARXNG_SECRET="$(openssl rand -hex 32)" \
  searxng/searxng:latest
```

2. Run `mcp-searxng` with Streamable HTTP transport pointing at SearXNG:

```bash
SEARXNG_URL=http://127.0.0.1:8080 npx -y mcp-searxng --transport streamable-http --port 8081
```

## 5. Hosted Exa MCP & Optional Tavily

- **Exa MCP** (`https://mcp.exa.ai/mcp`): Works out of the box in both `preview` and `local` modes with zero configuration. Add `EXA_API_KEY` only if you want higher personal rate limits.
- **Tavily** (`TAVILY_API_KEY`): Optional free-tier REST fallback capped at `TAVILY_MONTHLY_BUDGET=1000` credits/month in local SQLite tracking.

## 6. Optional Supabase Setup

By default, Trivia Engine 2.0 persists runs, ledger entries, approved questions, prompt history, and search caches locally under `./data/`.

To enable Supabase persistence:
1. Open the SQL editor in your Supabase dashboard.
2. Run the migration file: `supabase/migrations/20261203000001_trivia_engine_tables.sql`.
3. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env`.

**Note:** This migration creates dedicated `engine_*` tables and never touches or alters `public.questions`.

## 7. Starting & Stopping Locally

```bash
chmod +x scripts/*.sh
./scripts/check-local-services.sh
./scripts/start-local.sh
# Stop cleanly:
./scripts/stop-local.sh
```

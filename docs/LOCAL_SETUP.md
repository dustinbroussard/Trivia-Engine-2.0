# Local Setup Guide (Linux / Pop!_OS)

This guide covers running **Trivia Engine 2.0** locally on Pop!_OS / Ubuntu / Debian with local zero-cost MCP search servers and optional Supabase persistence.

## 1. Prerequisites

- **Node.js >= 22.18.0** (required for built-in TypeScript execution and `node:sqlite`)
- **Docker Compose v2** (for the bundled SearXNG stack)
- **uv** (for installing/running `free-search-mcp` with `uvx`)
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
FREE_SEARCH_MCP_URL=http://127.0.0.1:8000/mcp
SEARXNG_MCP_URL=http://127.0.0.1:8889/mcp

# Hosted MCP fallback
EXA_MCP_URL=https://mcp.exa.ai/mcp
```

Never place secret keys in `VITE_*` variables. All API keys stay strictly on the Express backend.
The server binds to `127.0.0.1` by default. For a remote deployment, only set `HOST=0.0.0.0` behind a trusted authentication layer or reverse proxy; this app's admin API does not provide user authentication. Terminate HTTPS at that proxy and enable HSTS there.

## 3. Running Local Free Search MCP (`free-search-mcp`)

Install [uv](https://docs.astral.sh/uv/getting-started/installation/) if needed, then run the upstream server in its own terminal. `uvx` downloads and runs the published binary without needing Rust or Python:

```bash
uvx free-search-mcp --transport streamable-http --host 127.0.0.1 --port 8000
```

The Streamable HTTP endpoint defaults to `/mcp`; set `FREE_SEARCH_MCP_URL=http://127.0.0.1:8000/mcp`. The server is stdio by default, so the `--transport` flag is required. To protect the HTTP endpoint, set `SEARCH_MCP_HTTP_TOKEN` in the server environment and the same value as `FREE_SEARCH_MCP_TOKEN` in this app's `.env`.

Security note: `Trivia Engine 2.0` explicitly filters out shell/command execution tools (such as `exec`, `shell`, or `bash`) discovered on external MCP servers so language models can only call web-search and webpage-fetch tools.

## 4. Running Local SearXNG + `searxng-mcp`

Use the upstream [shoutsid/searxng-mcp](https://github.com/shoutsid/searxng-mcp) stack, which configures SearXNG's JSON API and its MCP server together. Clone it once, then start both services:

```bash
git clone https://github.com/shoutsid/searxng-mcp.git ~/searxng-mcp
cd ~/searxng-mcp
./start.sh --http
```

This starts SearXNG at `http://127.0.0.1:8888` and the shared MCP HTTP endpoint at `http://127.0.0.1:8889/mcp`. Set `SEARXNG_MCP_URL=http://127.0.0.1:8889/mcp` in Trivia Engine's `.env`. The older standalone `npx mcp-searxng` command is not the supported setup for this project.

To stop the SearXNG stack, run `./stop.sh` from its checkout.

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

The check script reports local MCP endpoints as optional when they are not running. Search will then fall through to Exa and Tavily (when configured and allowed).

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f ".env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

echo "=== Trivia Engine 2.0 Local Service Check ==="

# 1. Node version check (Node 22.18+ required for native TypeScript execution)
if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js is not installed. Install Node 22+ (e.g. via nvm or nodesource)."
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
NODE_MINOR="$(node -p "process.versions.node.split('.')[1]")"
echo "[INFO] Node.js version: $(node -v)"
if (( NODE_MAJOR < 22 || (NODE_MAJOR == 22 && NODE_MINOR < 18) )); then
  echo "[ERROR] Node.js 22.18+ is required for native TypeScript execution and node:sqlite."
  exit 1
fi

# 2. Check OpenRouter key
if [[ -z "${OPENROUTER_API_KEY:-}" || "${OPENROUTER_API_KEY:-}" == "MY_OPENROUTER_API_KEY" ]]; then
  echo "[WARN] OPENROUTER_API_KEY is not set in .env (OpenRouter inference will fail until configured)."
else
  echo "[OK] OPENROUTER_API_KEY is set."
fi

# 3. Check local free-search-mcp endpoint
FREE_URL="${FREE_SEARCH_MCP_URL:-http://127.0.0.1:8000/mcp}"
if curl -sS --max-time 3 -o /dev/null "$FREE_URL" 2>/dev/null; then
  echo "[OK] free-search-mcp reachable at $FREE_URL"
else
  echo "[INFO] free-search-mcp not responding at $FREE_URL (optional local primary)."
fi

# 4. Check local searxng-mcp endpoint
SEARX_URL="${SEARXNG_MCP_URL:-http://127.0.0.1:8889/mcp}"
if curl -sS --max-time 3 -o /dev/null "$SEARX_URL" 2>/dev/null; then
  echo "[OK] searxng-mcp reachable at $SEARX_URL"
else
  echo "[INFO] searxng-mcp not responding at $SEARX_URL (optional local secondary)."
fi

# 5. Check hosted Exa MCP endpoint
EXA_URL="${EXA_MCP_URL:-https://mcp.exa.ai/mcp}"
if curl -sS --max-time 5 -o /dev/null "$EXA_URL" 2>/dev/null; then
  echo "[OK] exa-mcp reachable at $EXA_URL"
else
  echo "[WARN] exa-mcp did not respond at $EXA_URL"
fi

# 6. Check local data directory permissions
mkdir -p "$ROOT_DIR/data"
echo "[OK] Local data directory ready at $ROOT_DIR/data"

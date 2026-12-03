#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

mkdir -p "$ROOT_DIR/data"
PID_FILE="$ROOT_DIR/data/trivia-engine.pid"
LOG_FILE="$ROOT_DIR/data/trivia-engine.log"

if [[ -f "$PID_FILE" ]]; then
  OLD_PID="$(cat "$PID_FILE")"
  if kill -0 "$OLD_PID" 2>/dev/null; then
    echo "Trivia Engine 2.0 is already running (PID $OLD_PID)."
    exit 0
  fi
  rm -f "$PID_FILE"
fi

if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
  echo "Installing dependencies..."
  npm install
fi

export APP_RUNTIME_MODE="${APP_RUNTIME_MODE:-local}"
export FREE_MODELS_ONLY="${FREE_MODELS_ONLY:-true}"
export ALLOW_PAID_MODELS="${ALLOW_PAID_MODELS:-false}"
export ALLOW_PAID_SEARCH="${ALLOW_PAID_SEARCH:-false}"

echo "Starting Trivia Engine 2.0 in APP_RUNTIME_MODE=$APP_RUNTIME_MODE on port 3000..."
nohup npm run dev > "$LOG_FILE" 2>&1 &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"

sleep 2
if kill -0 "$NEW_PID" 2>/dev/null; then
  echo "Started Trivia Engine 2.0 (PID $NEW_PID). Logs: $LOG_FILE"
  echo "Dashboard URL: http://localhost:3000"
else
  echo "Failed to start server. Check $LOG_FILE"
  exit 1
fi

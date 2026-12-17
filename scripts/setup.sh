#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PWD/node_modules/.bin:$PATH"
if [[ ! -f .env ]]; then (umask 077; cp .env.example .env); fi
if ! docker info >/dev/null 2>&1; then open -a Docker || echo "Start Docker Desktop manually."; fi
npm ci --ignore-scripts --no-audit --no-fund
node_modules/.bin/omega --version
npm run check
if ! command -v gh >/dev/null; then brew install gh; fi
if ! command -v tirion >/dev/null; then
  installer=$(mktemp)
  trap 'rm -f "$installer"' EXIT
  curl --proto '=https' --proto-redir '=https' -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh -o "$installer"
  sh "$installer"
fi
npm run doctor

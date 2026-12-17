#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PWD/node_modules/.bin:$PATH"
if [ ! -f .env ]; then (umask 077; cp .env.example .env); fi
if ! docker info >/dev/null 2>&1; then open -a Docker || echo "Start Docker Desktop manually."; fi
npm ci --no-audit --no-fund
if [ ! -x node_modules/.bin/omega ]; then
  npm install --save-exact @future-agi/omega @future-agi/omega-core @future-agi/omega-sdk @future-agi/omega-memory fastify drizzle-orm octokit
fi
npm run check
if ! command -v gh >/dev/null; then brew install gh; fi
if ! command -v tirion >/dev/null; then
  installer=$(mktemp)
  trap 'rm -f "$installer"' EXIT
  curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh -o "$installer"
  sh "$installer"
fi
npm run doctor

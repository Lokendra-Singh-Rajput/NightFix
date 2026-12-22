#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PWD/node_modules/.bin:$PATH"
if [[ "$(node -p process.versions.node)" != "$(cat .nvmrc)" ]]; then
  echo "Use Node $(cat .nvmrc) with nvm use." >&2
  exit 1
fi
if [[ ! -x node_modules/.bin/omega ]]; then npm ci --ignore-scripts --no-audit; fi
node_modules/.bin/omega --version
node -e 'require("node:sqlite")'
for tool in git python3 gh tirion; do
  if command -v "$tool" >/dev/null; then "$tool" --version | head -1
  else echo "Missing $tool. See docs/WORKSPACE.md before using connected mode."; fi
done
echo "Run npm run dev for the dashboard. Setup has not contacted a model."

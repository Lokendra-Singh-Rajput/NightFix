#!/bin/bash
# Run from an authenticated Mac Terminal. No pushes, merges or model calls.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PWD/node_modules/.bin:$PATH"
npm run setup
gh auth status >/dev/null 2>&1 || { echo 'Use gh auth login before retrying.'; exit 1; }
repo=Lokendra-Singh-Rajput/NightFix
gh api "repos/$repo/commits/main" --jq .sha
for id in 26 27; do gh pr view "$id" -R "$repo" --json url,state,headRefOid,statusCheckRollup; done
tirion --version
node --test tests/credits.test.ts tests/languages.test.ts tests/external.test.ts
NIGHTFIX_PAGES=1 npm run build
node scripts/check-public.mjs
echo 'Open the printed 127.0.0.1 URL. Local jobs require explicit selection and Start.'
exec npm run dev -- --port 5198

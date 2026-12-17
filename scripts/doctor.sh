#!/bin/bash
set -u
export PATH="$HOME/.local/bin:$PWD/node_modules/.bin:$PATH"
missing=0
check() {
  local label="$1"
  shift
  if "$@" >/dev/null 2>&1; then echo "OK       $label"
  else echo "PENDING  $label"; missing=1; fi
}
check 'Node >=22.18' node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=18?0:1)'
check Git git status
check Java java -version
check Maven mvn -version
check SQLite node -e 'require("node:sqlite")'
check 'Docker engine' docker info
check 'GitHub CLI' gh --version
check 'GitHub login' gh auth status
check Tirion tirion --version
check Omega omega --version
for pkg in @future-agi/omega-core @future-agi/omega-sdk @future-agi/omega-memory fastify drizzle-orm octokit; do
  check "$pkg" test -f "node_modules/$pkg/package.json"
done
check 'SonarCloud variables present' node --env-file-if-exists=.env -e 'process.exit(["SONAR_TOKEN","SONAR_ORGANIZATION","SONAR_PROJECT_KEY"].every(k=>process.env[k])?0:1)'
echo "Model access and cloud permissions need live verification."
exit "$missing"

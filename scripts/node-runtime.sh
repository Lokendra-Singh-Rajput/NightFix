# Source from the repository root. Keep Node selection local to this script.
nightfix_select_node() {
  local required candidate
  required="$(cat .nvmrc)"
  if [[ "$(node -p process.versions.node 2>/dev/null)" == "$required" ]]; then
    return 0
  fi
  for candidate in "${NVM_DIR:-$HOME/.nvm}/versions/node/v$required/bin" /opt/homebrew/bin /usr/local/bin; do
    if [[ -x "$candidate/node" && "$("$candidate/node" -p process.versions.node)" == "$required" ]]; then
      export PATH="$candidate:$PATH"
      echo "Using Node $required from $candidate"
      return 0
    fi
  done
  echo "NightFix needs Node $required. Install it with nvm install $required or put it on PATH." >&2
  return 1
}
nightfix_select_node

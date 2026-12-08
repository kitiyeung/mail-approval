#!/bin/bash
# The whole integration test from nothing: a throwaway OpenClaw gateway in a temporary folder, the fake Telegram and
# scripted model, the packed plugin installed from its .tgz, then scenario.sh. Nothing here touches a real gateway,
# Telegram account or mailbox. Needs Node 24, jq, curl and the plugin's npm dependencies (npm ci in openclaw-plugin).
# Usage: tools/real-gateway/run.sh [run folder]
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
PLUGIN="$REPO/openclaw-plugin"
RUN_DIR="${1:-$(mktemp -d)}"
mkdir -p "$RUN_DIR"
RUN_DIR="$(cd "$RUN_DIR" && pwd)"
export PATH="$PLUGIN/node_modules/.bin:$PATH"
export OPENCLAW_STATE_DIR="$RUN_DIR/state" OPENCLAW_CONFIG_PATH="$RUN_DIR/openclaw.json" TG_PORT=8081 RUN_DIR
pids=()
cleanup(){ for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; }
trap cleanup EXIT

echo "== run folder: $RUN_DIR"
token="$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("hex"))')"
sed -e "s|REPLACE_WITH_REPO|$REPO|; s|REPLACE_WITH_RUN_DIR|$RUN_DIR|; s|replace-with-a-local-test-token|$token|" \
  "$HERE/openclaw.example.json" > "$OPENCLAW_CONFIG_PATH"

node "$HERE/fakes.mjs" 8081 8082 "$RUN_DIR" > "$RUN_DIR/fakes.log" 2>&1 & pids+=($!)

(cd "$PLUGIN" && npm run build >/dev/null && rm -f ./*.tgz && npm pack --silent >/dev/null)
openclaw plugins install "$(ls "$PLUGIN"/kitiyeung-openclaw-mail-approval-*.tgz)" --accept-capabilities --force
openclaw config set plugins.entries.mail-approval.config "$(jq -c . "$HERE/plugin-config.json")" --strict-json

openclaw gateway run > "$RUN_DIR/gateway.log" 2>&1 & pids+=($!)
for _ in $(seq 1 120); do grep -q "http server listening" "$RUN_DIR/gateway.log" && break; sleep 1; done
grep -q "mail-approval: trusted-recipient list" "$RUN_DIR/gateway.log" || { echo "FAIL the gateway did not load mail-approval"; tail -40 "$RUN_DIR/gateway.log"; exit 1; }
echo "PASS the gateway loaded the packed plugin"

"$HERE/scenario.sh"

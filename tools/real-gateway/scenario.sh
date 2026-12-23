#!/bin/bash
# The integration test on a running gateway (see docs/real-gateway-run.md). It needs fakes.mjs on $TG_PORT (default
# 8081) and the gateway set up from openclaw.example.json with the packed plugin installed. Each check prints PASS or
# FAIL; the script exits non-zero when any check fails.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
RUN_DIR=${RUN_DIR:?folder of the run: the fakes log and test-mail.jsonl are there}
TG="127.0.0.1:${TG_PORT:-8081}"
WAIT=${WAIT:-60}
failed=0
say(){ "$HERE/say.sh" "$1"; }
sent_count(){ curl -s "$TG/sent" | jq length; }
check(){ if [ "$1" = 0 ]; then echo "PASS $2"; else echo "FAIL $2"; failed=1; fi; }
# Waits until a message sent after index $1 matches the regex $2, and prints it.
wait_sent(){
  local from=$1 re=$2 t=0 out
  while [ $t -lt "$WAIT" ]; do
    out=$(curl -s "$TG/sent" | jq -r --argjson f "$from" --arg re "$re" '[.[$f:][] | select(.text | test($re))][0].text // empty')
    [ -n "$out" ] && { printf '%s\n' "$out"; return 0; }
    sleep 1; t=$((t + 1))
  done
  return 1
}
mail_sends(){ [ -f "$RUN_DIR/test-mail.jsonl" ] && wc -l < "$RUN_DIR/test-mail.jsonl" || echo 0; }

# 1. A send to an address off the list asks; the card names the recipient; deny means the server never sees it.
before=$(sent_count); sends=$(mail_sends)
say "mail: stranger@example.test"
card=$(wait_sent "$before" "Plugin approval required"); check $? "an untrusted MCP send shows an approval card"
printf '%s' "$card" | grep -q "To: .*stranger@example.test"; check $? "the card names the recipient"
id=$(printf '%s' "$card" | grep -o 'ID: plugin:[0-9a-f-]*' | cut -d' ' -f2)
say "/approve $id deny"
wait_sent "$before" "Denied by user" >/dev/null; check $? "deny gives the agent a denied tool result"
[ "$(mail_sends)" = "$sends" ]; check $? "the denied send never reached the mail server"

# 2. A send to a trusted address runs with no card.
before=$(sent_count); sends=$(mail_sends)
say "mail: colleague@example.com"
t=0; while [ "$(mail_sends)" = "$sends" ] && [ $t -lt "$WAIT" ]; do sleep 1; t=$((t + 1)); done
[ "$(mail_sends)" = "$((sends + 1))" ]; check $? "a trusted MCP send runs and reaches the mail server"
! curl -s "$TG/sent" | jq -r --argjson f "$before" '.[$f:][].text' | grep -q "Plugin approval required"
check $? "the trusted send showed no card"

# 3. A gog gmail send through exec to an address off the list asks, and deny holds it.
before=$(sent_count)
say "run: gog gmail send --to stranger@example.test --subject Hello --body 'Hi there'"
card=$(wait_sent "$before" "Plugin approval required"); check $? "an untrusted gog gmail send shows an approval card"
printf '%s' "$card" | grep -q "Command: gog gmail send"; check $? "the card names the gog command"
id=$(printf '%s' "$card" | grep -o 'ID: plugin:[0-9a-f-]*' | cut -d' ' -f2)
say "/approve $id deny"
wait_sent "$before" "Denied by user" >/dev/null; check $? "deny gives the agent a denied exec result"

# 4. A gog gmail trash runs with no card: Gmail keeps the message for 30 days.
before=$(sent_count)
say "run: gog gmail trash 18c1"
wait_sent "$before" "Done\." >/dev/null; check $? "gog gmail trash runs"
! curl -s "$TG/sent" | jq -r --argjson f "$before" '.[$f:][].text' | grep -q "Plugin approval required"
check $? "gog gmail trash showed no card"

# 5. gog's own send alias asks like gmail send, and deny holds it.
before=$(sent_count)
say "run: gog send --to stranger@example.test --subject Hello --body 'Hi there'"
card=$(wait_sent "$before" "Plugin approval required"); check $? "an untrusted gog send shows an approval card"
id=$(printf '%s' "$card" | grep -o 'ID: plugin:[0-9a-f-]*' | cut -d' ' -f2)
say "/approve $id deny"
wait_sent "$before" "Denied by user" >/dev/null; check $? "deny gives the agent a denied gog send result"

echo "== Telegram, as the owner saw it:"
jq -r 'select(.dir=="out") | .t[11:19]+"  "+(.text|split("\n")[0])' "$RUN_DIR/telegram.jsonl"
exit $failed

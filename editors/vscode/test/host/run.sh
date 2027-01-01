#!/bin/sh
# Runs suite.js in a real editor with a throwaway profile: EDITOR_BIN=<Code or Cursor binary> test/host/run.sh
# Add LAKON_UNTRUSTED=1 to check that nothing is run in an untrusted workspace.
set -u
here=$(cd "$(dirname "$0")/../.." && pwd)
bin=${EDITOR_BIN:-/Applications/Visual Studio Code.app/Contents/MacOS/Electron}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/lk.XXXXXX")
mkdir -p "$tmp/w" "$tmp/u/User" "$tmp/e"
printf '{ "lakon.cliPath": "%s" }\n' "$here/../../lakon/src/cli.ts" > "$tmp/u/User/settings.json"
if [ -n "${LAKON_UNTRUSTED:-}" ]; then
  trust=""
  printf '{ "lakon.cliPath": "%s", "security.workspace.trust.enabled": true, "security.workspace.trust.startupPrompt": "never" }\n' "$here/../../lakon/src/cli.ts" > "$tmp/u/User/settings.json"
else
  trust="--disable-workspace-trust"
fi
printf 'screen A\n  state on: Bool = false\n  state off: Bool = false\n  toggle on "On"\n  text "x" when on && off\n' > "$tmp/w/a.lakon"
export LAKON_HOST_LOG="$tmp/log"
unset ELECTRON_RUN_AS_NODE
"$bin" "$tmp/w" --extensionDevelopmentPath="$here" --extensionTestsPath="$here/test/host/suite.js" \
  --user-data-dir="$tmp/u" --extensions-dir="$tmp/e" --disable-extensions $trust \
  --skip-welcome --skip-release-notes > "$tmp/editor.log" 2>&1 &
editor=$!
( sleep "${HOST_TIMEOUT:-60}"; kill "$editor" 2>/dev/null ) > /dev/null 2>&1 &
watch=$!
wait "$editor"; status=$?
kill "$watch" 2>/dev/null; wait "$watch" 2>/dev/null
cat "$tmp/log" 2>/dev/null || { echo "suite did not run"; tail -30 "$tmp/editor.log"; }
rm -rf "$tmp"
exit $status

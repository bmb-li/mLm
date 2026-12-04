#!/usr/bin/env bash
#
# Stage the web terminal used by the VM screen.
#
# The terminal is xterm.js inside a WebView: it renders real TUI output (vim,
# htop, the agent REPL) which a plain Text view cannot. The files are copied into
# Android assets, which are gitignored, so run this once per clone (and after
# bumping @xterm/xterm).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/android/app/src/main/assets/terminal"
SRC="$ROOT/node_modules/@xterm/xterm"

if [ ! -f "$SRC/lib/xterm.js" ]; then
  echo "==> installing @xterm/xterm"
  (cd "$ROOT" && npm install --no-save --no-audit --no-fund @xterm/xterm@5.5.0)
fi

mkdir -p "$DEST"
install -m 0644 "$SRC/lib/xterm.js" "$DEST/xterm.js"
install -m 0644 "$SRC/css/xterm.css" "$DEST/xterm.css"
install -m 0644 "$ROOT/scripts/terminal/index.html" "$DEST/index.html"

echo "==> terminal assets staged in $DEST"
ls -la "$DEST"
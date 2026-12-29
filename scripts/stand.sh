#!/usr/bin/env bash
# Run the client from source against the local stand (cortex :3100, gateway :18443).
#   scripts/stand.sh            — run (rebuilds if sources are newer than the build)
#   scripts/stand.sh --build    — force rebuild and run
#   scripts/stand.sh --bg       — run in background, log to $MB_USER_DATA/client.log
# The megabrain:// link handler is registered to this same script, so a post-login link
# is routed to the already open window (both instances share the same MB_USER_DATA and addresses).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export MB_USER_DATA="${MB_USER_DATA:-$HOME/.local/share/megabrain-dev}"
export MB_CORTEX_URL="${MB_CORTEX_URL:-http://127.0.0.1:3100}"
export MB_GATEWAY_URL="${MB_GATEWAY_URL:-ws://127.0.0.1:18443/v1/connect}"
export DISPLAY="${DISPLAY:-:0}"
mkdir -p "$MB_USER_DATA"
# Run the Electron binary directly: `node_modules/.bin/electron` is a node script, and a link handler
# launched by a browser from the GNOME environment does not have node in PATH ("exec: node: not found").
ELECTRON="$ROOT/node_modules/electron/dist/$(cat "$ROOT/node_modules/electron/path.txt")"

build=0
bg=0
args=()
for a in "$@"; do
  case "$a" in
    --build) build=1 ;;
    --bg) bg=1 ;;
    *) args+=("$a") ;;
  esac
done

# megabrain://… link from the browser: forward it to the running instance without building or checks.
if [[ ${#args[@]} -gt 0 && "${args[0]}" == megabrain://* ]]; then
  exec "$ELECTRON" "$ROOT" "${args[@]}"
fi

# Handler for megabrain:// → this script.
desktop="$HOME/.local/share/applications/megabrain-dev.desktop"
want="Exec=$ROOT/scripts/stand.sh %u"
if ! grep -qxF "$want" "$desktop" 2>/dev/null || ! grep -qxF "Name=Meridian0 (стенд)" "$desktop"; then
  mkdir -p "$(dirname "$desktop")"
  cat >"$desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Meridian0 (стенд)
$want
NoDisplay=true
MimeType=x-scheme-handler/megabrain;
EOF
  xdg-mime default megabrain-dev.desktop x-scheme-handler/megabrain 2>/dev/null || true
  update-desktop-database "$(dirname "$desktop")" 2>/dev/null || true
fi

# Check build inputs only. A change in the package scripts can switch the renderer bundler.
needs_build() {
  [[ -f "$ROOT/dist/main/main.cjs" && -f "$ROOT/renderer/out/index.html" && -f "$ROOT/renderer/out/csp.json" ]] || return 0
  [[ -n "$(find "$ROOT/src" "$ROOT/renderer" "$ROOT/package.json" "$ROOT/pnpm-lock.yaml" "$ROOT/tsconfig.json" \
    "$ROOT/scripts/build-app.mjs" "$ROOT/scripts/csp-hashes.mjs" \
    \( -name .next -o -name out \) -prune -o -type f -newer "$ROOT/dist" -print -quit)" ]]
}
if [[ $build -eq 1 ]] || needs_build; then
  echo "сборка клиента…"
  (cd "$ROOT" && pnpm build)
  touch "$ROOT/dist"
fi

curl -sf -o /dev/null "$MB_CORTEX_URL/docs" || echo "внимание: cortex не отвечает на $MB_CORTEX_URL" >&2

echo "запуск Electron…"
if [[ $bg -eq 1 ]]; then
  nohup "$ELECTRON" "$ROOT" "${args[@]}" >"$MB_USER_DATA/client.log" 2>&1 &
  echo "клиент запущен в фоне (pid $!), лог: $MB_USER_DATA/client.log"
else
  exec "$ELECTRON" "$ROOT" "${args[@]}"
fi

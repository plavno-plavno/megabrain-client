#!/usr/bin/env bash
# Запуск клиента из исходников против локального стенда (cortex :3100, шлюз :18443).
#   scripts/stand.sh            — запустить (пересобирает, если исходники новее сборки)
#   scripts/stand.sh --build    — пересобрать принудительно и запустить
#   scripts/stand.sh --bg       — запустить в фоне, лог в $MB_USER_DATA/client.log
# Обработчик ссылок megabrain:// регистрируется на этот же скрипт, поэтому ссылка после входа
# попадает в уже открытое окно (одинаковые MB_USER_DATA и адреса у обоих экземпляров).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export MB_USER_DATA="${MB_USER_DATA:-$HOME/.local/share/megabrain-dev}"
export MB_CORTEX_URL="${MB_CORTEX_URL:-http://127.0.0.1:3100}"
export MB_GATEWAY_URL="${MB_GATEWAY_URL:-ws://127.0.0.1:18443/v1/connect}"
export DISPLAY="${DISPLAY:-:0}"
mkdir -p "$MB_USER_DATA"
# Бинарник Electron напрямую: `node_modules/.bin/electron` — скрипт на node, а у обработчика ссылок,
# запущенного браузером из окружения GNOME, node в PATH нет («exec: node: not found»).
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

# Ссылка megabrain://… от браузера: передать её в работающий экземпляр без сборки и проверок.
if [[ ${#args[@]} -gt 0 && "${args[0]}" == megabrain://* ]]; then
  exec "$ELECTRON" "$ROOT" "${args[@]}"
fi

# Обработчик megabrain:// → этот скрипт.
desktop="$HOME/.local/share/applications/megabrain-dev.desktop"
want="Exec=$ROOT/scripts/stand.sh %u"
if ! grep -qxF "$want" "$desktop" 2>/dev/null; then
  mkdir -p "$(dirname "$desktop")"
  cat >"$desktop" <<EOF
[Desktop Entry]
Type=Application
Name=megabrain (стенд)
$want
NoDisplay=true
MimeType=x-scheme-handler/megabrain;
EOF
  xdg-mime default megabrain-dev.desktop x-scheme-handler/megabrain 2>/dev/null || true
  update-desktop-database "$(dirname "$desktop")" 2>/dev/null || true
fi

# Пересборка, если исходники новее сборки.
if [[ $build -eq 1 || ! -d "$ROOT/dist" ]] || [[ -n "$(find "$ROOT/src" "$ROOT/renderer" -newer "$ROOT/dist" -type f -not -path '*/.next/*' -print -quit 2>/dev/null)" ]]; then
  echo "сборка клиента…"
  (cd "$ROOT" && pnpm build >/dev/null)
  touch "$ROOT/dist"
fi

curl -sf -o /dev/null "$MB_CORTEX_URL/docs" || echo "внимание: cortex не отвечает на $MB_CORTEX_URL" >&2

if [[ $bg -eq 1 ]]; then
  nohup "$ELECTRON" "$ROOT" "${args[@]}" >"$MB_USER_DATA/client.log" 2>&1 &
  echo "клиент запущен в фоне (pid $!), лог: $MB_USER_DATA/client.log"
else
  exec "$ELECTRON" "$ROOT" "${args[@]}"
fi

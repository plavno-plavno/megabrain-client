#!/usr/bin/env bash
# Launch the English demo separately from the operator's saved session.
set -euo pipefail
export MB_USER_DATA="$HOME/.local/share/meridian0-demo-en"
exec "$(dirname "$0")/stand.sh" "$@"

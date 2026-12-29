#!/usr/bin/env bash
# Use the stand's normal operator session, with the English demo view enabled.
set -euo pipefail
export MB_ATLAS_DEMO=1
exec "$(dirname "$0")/stand.sh" "$@"

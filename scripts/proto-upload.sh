#!/usr/bin/env bash
# Uploads the ticket 3 prototype page to R2 under proto/. Uses wrangler's login.
# Usage: scripts/proto-upload.sh [--local]   (--local writes to wrangler dev's local R2)
set -euo pipefail
cd "$(dirname "$0")/.."
where="--remote"; [[ "${1:-}" == "--local" ]] && where="--local"
src=prototype/signed-iframe
bucket=shard-files

type_for() {
  case "$1" in
    *.html) echo "text/html; charset=utf-8" ;;
    *.css)  echo "text/css; charset=utf-8" ;;
    *.js)   echo "text/javascript; charset=utf-8" ;;
    *.json) echo "application/json" ;;
    *.txt)  echo "text/plain; charset=utf-8" ;;
    *.png)  echo "image/png" ;;
    *.woff2) echo "font/woff2" ;;
    *) echo "unknown type: $1" >&2; exit 1 ;;
  esac
}

cd apps/content   # so wrangler finds the bucket binding config
find "../../$src" -type f ! -name '.*' | sort | while read -r f; do
  key="proto/${f#../../"$src"/}"
  echo "-> $key"
  pnpm exec wrangler r2 object put "$bucket/$key" --file "$f" --content-type "$(type_for "$f")" "$where" >/dev/null
done

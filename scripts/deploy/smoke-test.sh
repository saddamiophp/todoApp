#!/usr/bin/env bash
# Post-deploy smoke tests against a deployed environment. Usage: smoke-test.sh https://staging.example.com
set -euo pipefail
URL="${1:?base URL}"; URL="${URL%/}"
fail() { echo "::error::smoke test failed: $*"; exit 1; }

# HTTP must redirect to HTTPS.
HTTP_URL="http://${URL#https://}"
code=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$HTTP_URL/" || true)
case "$code" in 30[1278]\ https://*) echo "http -> https redirect ok ($code)";; *) fail "HTTP did not redirect to HTTPS: $code";; esac

# /api/health green (retry while the new tasks warm up).
for i in $(seq 1 30); do
  body=$(curl -sf "$URL/api/health" || true)
  [ -n "$body" ] && { echo "health: $body"; break; }
  sleep 5
  [ "$i" = 30 ] && fail "/api/health not healthy"
done

# Public pages render; API rejects anonymous access.
for p in / /login /signup; do
  c=$(curl -s -o /dev/null -w '%{http_code}' -L "$URL$p"); [ "$c" = 200 ] || fail "$p returned $c"
done
c=$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/tasks"); [ "$c" = 401 ] || fail "/api/tasks anonymous returned $c (expected 401)"
echo "smoke tests passed"

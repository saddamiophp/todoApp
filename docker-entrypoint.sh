#!/bin/sh
set -e
# In AWS the database credentials arrive as separate Secrets Manager fields (the generated password is
# alphanumeric, so it is URL-safe). Locally DATABASE_URL is set directly.
if [ -z "$DATABASE_URL" ] && [ -n "$DB_HOST" ]; then
  export DATABASE_URL="postgres://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT:-5432}/${DB_NAME:-todo}?sslmode=require"
fi
case "$1" in
  web) exec node server.js ;;
  worker) NODE_PATH=/app/worker_node_modules exec node worker.js ;;
  migrate) NODE_PATH=/app/worker_node_modules exec node migrate.js ;;
  *) exec "$@" ;;
esac

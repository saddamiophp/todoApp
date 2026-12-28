#!/bin/sh
set -e
case "$1" in
  web) exec node server.js ;;
  worker) NODE_PATH=/app/worker_node_modules exec node worker.js ;;
  *) exec "$@" ;;
esac

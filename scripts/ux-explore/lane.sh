#!/usr/bin/env bash
# One isolated Hayzen lane (local server + built web UI + throwaway data) per tester.
# usage: lane.sh <n> build|start|stop|restart|reset
#   build    bake the lane's server URL and token into its own web build
#   restart  stop and start, keeping data (like quitting and reopening the app)
#   reset    wipe the lane's data and start fresh (first run again)
# Lane n serves the app at http://127.0.0.1:518n/ and its server on port 3790n.
# All state lives under $UX_RUN_DIR (default: $TMPDIR/hayzen-ux), never in a real hayzen-data folder.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
RUN="${UX_RUN_DIR:-${TMPDIR:-/tmp}/hayzen-ux}"
N=${1:?lane number}; CMD=${2:?command}
L="$RUN/lane$N"; SERVER_PORT=$((37900+N)); WEB_PORT=$((5180+N))
mkdir -p "$L"

free_port() { lsof -ti "tcp:$1" -sTCP:LISTEN 2>/dev/null | xargs -r kill 2>/dev/null; }
listening() { lsof -ti "tcp:$1" -sTCP:LISTEN >/dev/null 2>&1; }

case "$CMD" in
  build)
    cd "$REPO/apps/web" && VITE_HAYZEN_WS_URL="ws://127.0.0.1:$SERVER_PORT/rpc" VITE_HAYZEN_TOKEN="ux-lane-$N-token" \
      npx vite build --outDir "$L/web" --emptyOutDir >"$L/build.log" 2>&1 && echo "built lane $N" || { tail -20 "$L/build.log"; exit 1; } ;;
  start)
    [ -d "$L/web" ] || "$0" "$N" build || exit 1
    mkdir -p "$L/data" "$L/shots"
    (cd "$REPO/apps/server" && LANE=$N LANE_DATA="$L/data" LANE_WEB="$L/web" exec nohup npx tsx "$HERE/lane-server.mts") >"$L/server.log" 2>&1 </dev/null &
    (cd "$REPO/apps/web" && exec nohup npx vite preview --outDir "$L/web" --host 127.0.0.1 --port "$WEB_PORT" --strictPort) >"$L/web.log" 2>&1 </dev/null &
    sleep 4; cat "$L/server.log"; echo "app: http://127.0.0.1:$WEB_PORT/  (data: $L/data)" ;;
  stop)
    free_port "$SERVER_PORT"; free_port "$WEB_PORT"
    for _ in 1 2 3 4 5 6 7 8 9 10; do listening "$SERVER_PORT" || listening "$WEB_PORT" || break; sleep 0.5; done
    echo "stopped lane $N" ;;
  restart) "$0" "$N" stop; "$0" "$N" start ;;
  reset) "$0" "$N" stop; rm -rf "$L/data"; "$0" "$N" start ;;
  *) echo "unknown command: $CMD" >&2; exit 2 ;;
esac

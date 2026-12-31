#!/usr/bin/env bash
# Isolated start/stop/restart/health for a local SearXNG checkout (no systemd install).
# Usage: drill.sh start|stop|restart|status|health [TARGET_DIR]
set -euo pipefail
CMD="${1:-status}"
TARGET="${2:-${ZY_SEARXNG_HOME:-$HOME/.local/share/zy-searxng}}"
SRC="$TARGET/searxng"
PORT="${ZY_SEARXNG_PORT:-8899}"
BIND="${ZY_SEARXNG_BIND:-127.0.0.1}"
PIDFILE="$TARGET/searxng.pid"
LOGFILE="$TARGET/searxng.log"
SETTINGS="${ZY_SEARXNG_SETTINGS_PATH:-$TARGET/config/settings.yml}"
[ -f "$SETTINGS" ] || SETTINGS="$TARGET/settings.yml"
if [ ! -f "$SETTINGS" ] && [ -f "$TARGET/../settings.yml" ]; then SETTINGS="$TARGET/../settings.yml"; fi
health() {
  curl --noproxy '*' -fsS --max-time 5 "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1 \
    || curl --noproxy '*' -fsS --max-time 8 "http://127.0.0.1:${PORT}/search?q=ping&format=json" >/dev/null 2>&1
}
running_pid() {
  if [ -f "$PIDFILE" ]; then p="$(cat "$PIDFILE" 2>/dev/null || true)"; if [ -n "${p:-}" ] && kill -0 "$p" 2>/dev/null; then echo "$p"; return 0; fi; fi
  return 1
}
case "$CMD" in
  start)
    if running_pid >/dev/null; then echo "already running pid=$(running_pid)"; exit 0; fi
    [ -x "$SRC/.venv/bin/python" ] || { echo "venv missing; run install.sh first" >&2; exit 1; }
    cd "$SRC"
    env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy -u NO_PROXY -u no_proxy \
      SEARXNG_SETTINGS_PATH="$SETTINGS" PYTHONPATH="$SRC" \
      nohup "$SRC/.venv/bin/python" "$SRC/searx/webapp.py" >>"$LOGFILE" 2>&1 &
    echo $! > "$PIDFILE"
    for i in $(seq 1 30); do health && { echo "started pid=$(cat "$PIDFILE") on ${BIND}:${PORT}"; exit 0; }; sleep 1; done
    echo "start failed; see $LOGFILE" >&2; exit 1 ;;
  stop)
    if running_pid >/dev/null; then kill "$(running_pid)" 2>/dev/null || true; for i in $(seq 1 10); do running_pid >/dev/null || break; sleep 1; done; fi
    rm -f "$PIDFILE"; echo "stopped" ;;
  restart)
    "$0" stop "$TARGET"; "$0" start "$TARGET" ;;
  status)
    if running_pid >/dev/null; then echo "running pid=$(running_pid) port=${PORT}"; else echo "stopped"; exit 1; fi ;;
  health)
    health && echo "health ok http://127.0.0.1:${PORT}" || { echo "health failed"; exit 1; } ;;
  *) echo "usage: drill.sh start|stop|restart|status|health [TARGET_DIR]" >&2; exit 2 ;;
esac

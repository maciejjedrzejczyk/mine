#!/usr/bin/env bash
# Run every suite and every browser harness, and fail if any of them fails
# (T-01 / F-10). Before this the suites printed the word FAIL and exited 0, so a
# green run meant nothing.
#
#   test/run-all.sh              node suites + every browser harness
#   PORT=8010 test/run-all.sh    use a different server port
#   test/run-all.sh smoke geom   only these node suites
#   test/run-all.sh play views   only these browser harnesses
#
# Starts its own `python3 -m http.server` if nothing is already listening on $PORT,
# and shuts it down again on exit. macOS has no `timeout` binary, so nothing here
# wraps commands in one.

set -u
cd "$(dirname "$0")/.." || exit 1

PORT="${PORT:-8000}"
NODE_ALL=(smoke geom biome blocks light shapes lod body flow fall clock season weather ecology map keys path entity survival)
WEB_ALL=(play stream stream+nogen=sync slots views fog sky water cull perf gen-parity creatures)
FAILED=()
RAN=0

note() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

# ---- does anything already serve $PORT? ----
listening() {
  python3 - "$PORT" <<'PY'
import socket, sys
s = socket.socket(); s.settimeout(0.4)
try:
    s.connect(("127.0.0.1", int(sys.argv[1]))); sys.exit(0)
except OSError:
    sys.exit(1)
finally:
    s.close()
PY
}

SERVER_PID=""
start_server() {
  note "starting python3 -m http.server $PORT"
  python3 -m http.server "$PORT" >/dev/null 2>&1 &
  SERVER_PID=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do listening && return 0; sleep 0.3; done
  echo "could not start a server on port $PORT" >&2
  return 1
}
stop_server() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" >/dev/null 2>&1; wait "$SERVER_PID" 2>/dev/null; fi
}
trap stop_server EXIT

# ---- what to run: the arguments, or everything ----
NODE_RUN=() WEB_RUN=()
if [ $# -gt 0 ]; then
  for a in "$@"; do
    hit=""
    case " ${NODE_ALL[*]} " in *" $a "*) NODE_RUN+=("$a"); hit=1;; esac
    case " ${WEB_ALL[*]} " in *" $a "*) WEB_RUN+=("$a"); hit=1;; esac
    if [ -z "$hit" ]; then
      echo "unknown suite '$a' (node: ${NODE_ALL[*]} | browser: ${WEB_ALL[*]})" >&2; exit 2
    fi
  done
else
  NODE_RUN=("${NODE_ALL[@]}"); WEB_RUN=("${WEB_ALL[@]}")
fi

# bash 3.2 (the macOS default) treats "${arr[@]}" on an empty array as an unset
# variable under set -u, so every expansion is guarded by its length.
for s in ${NODE_RUN+"${NODE_RUN[@]}"}; do
  RAN=$((RAN + 1))
  note "node test/$s.js"
  if ! node "test/$s.js"; then FAILED+=("$s"); fi
done

if [ ${#WEB_RUN[@]} -gt 0 ] && ! listening; then
  start_server || { echo "harnesses need a server on port $PORT"; exit 1; }
fi

# A cache buster, every page, every run. Chrome keys its HTTP cache on the URL and
# this script always asked for the same one, so a page whose JS changed between runs
# could be served from the cache and the suite would test a stale build. That is what
# made play.html fail inside the suite and pass on its own: standalone runs carried a
# random ?cb=, this loop did not.
CB="$(date +%s)-$$"
for h in ${WEB_RUN+"${WEB_RUN[@]}"}; do
  RAN=$((RAN + 1))
  # an entry may carry extra query params after a '+': 'stream+nogen=sync' runs
  # test/stream.html with the worker disabled, so the fallback stays a tested path
  file="${h%%+*}"; extra=""; shown=""
  case "$h" in *+*) extra="&${h#*+}"; shown=" ?${h#*+}";; esac
  note "test/$file.html$shown"
  if ! PORT="$PORT" ./tools/headless.sh "test/$file.html?seed=4242${extra}&cb=$CB"; then FAILED+=("$h"); fi
done

note "summary"
printf '%s\n' "ran $RAN suites/harnesses"
if [ ${#FAILED[@]} -gt 0 ]; then
  printf '%s\n' "FAILED: ${FAILED[*]}"
  exit 1
fi
printf '%s\n' "RESULT PASS all $RAN green"

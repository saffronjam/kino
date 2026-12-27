#!/usr/bin/env bash
set -euo pipefail
umask 077
export KINO_MEDIA="$1" KINO_DATA="${KINO_DATA:-.kino/server}" KINO_WORKER_DATA="${KINO_WORKER_DATA:-.kino/worker}"
export KINO_ORIGIN="http://localhost:${KINO_DEV_PORT:-3000}" KINO_BIND=127.0.0.1:8080 KINO_WORKER_BIND=127.0.0.1:7443 KINO_WORKER_URL=https://localhost:7443
[[ -d "$KINO_MEDIA" ]] || { echo "Missing media directory $KINO_MEDIA" >&2; exit 1; }
cargo build --locked --workspace
mkdir -p "$KINO_DATA" "$KINO_WORKER_DATA"
# Keep the local encryption key separate from the database and browser process.
if [[ ! -v KINO_SECRET_KEY ]]; then
 key_file="${XDG_CONFIG_HOME:-$HOME/.config}/kino/dev.key"
 if [[ ! -e "$key_file" ]]; then
  mkdir -p "$(dirname "$key_file")"
  (set -o noclobber; openssl rand -hex 32 > "$key_file")
 fi
 KINO_SECRET_KEY=$(<"$key_file")
fi
if [[ ! "$KINO_SECRET_KEY" =~ ^[[:xdigit:]]{64}$ ]]; then
 echo "Expected a 32-byte hexadecimal Kino development key" >&2
 exit 1
fi
pids=()
token=$(mktemp)
cleanup() {
 for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
 wait || true
 rm -f "$token"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
KINO_SECRET_KEY="$KINO_SECRET_KEY" target/debug/kino-server & pids+=("$!")
for _ in {1..150};do
 kill -0 "${pids[0]}"
 if [[ $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/api/library) == 401 ]];then break;fi
 sleep 0.1
done
if [[ ! -f "$KINO_WORKER_DATA/identity.json" ]];then
 target/debug/kino-server join-token > "$token"
fi
target/debug/kino-worker --server http://localhost:8080 --join-file "$token" & pids+=("$!")
(cd web && exec bun --hot dev.ts) & pids+=("$!")
echo "First start? Run just bootstrap in another terminal."
wait -n

#!/usr/bin/env bash
set -euo pipefail
umask 077
work=$(mktemp -d)
export KINO_DATA="$work/server" KINO_MEDIA="$work/media" KINO_ORIGIN=http://localhost:3088 KINO_BIND=127.0.0.1:3088 KINO_WORKER_BIND=127.0.0.1:7448 KINO_WORKER_URL=https://localhost:7448 KINO_SERVER=http://localhost:3088
export KINO_WORKER_PKI_PROVIDER=builtin KINO_SECRET_KEY="$(openssl rand -hex 32)" TMDB_TOKEN=''
unset OPENSUBTITLES_API_KEY OPENSUBTITLES_USERNAME OPENSUBTITLES_PASSWORD KINO_SHARED_MEDIA
mkdir -p "$KINO_MEDIA"
pids=()
cleanup(){
 local result=$?
 for pid in "${pids[@]}";do kill "$pid" 2>/dev/null || true;done
 wait || true
 if ((result));then tail -n 16 "$work"/*.log;fi
 rm -rf "$work"
}
trap cleanup EXIT
ffmpeg -v error -f lavfi -i testsrc2=s=1280x720:r=24 -f lavfi -i sine -t 25 -c:v libx264 -preset ultrafast -threads 5 -c:a aac "$KINO_MEDIA/Summer (2026).mp4"
ffmpeg -v error -i "$KINO_MEDIA/Summer (2026).mp4" -c copy "$KINO_MEDIA/Island.S01E03.mkv"
printf '1\n00:00:00,000 --> 00:00:15,000\nMy test subtitle\n' > "$KINO_MEDIA/Summer (2026).sv.srt"
target/debug/kino-server bootstrap > "$work/url"
target/debug/kino-server > "$work/server.log" 2>&1 & pids+=("$!")
for _ in {1..100}; do if curl -sf "$KINO_ORIGIN/" >/dev/null;then break;fi;sleep .1;done
kill -0 "${pids[0]}"
for n in 1 2;do
 target/debug/kino-server join-token > "$work/join$n"
 target/debug/kino-worker --name "Worker$n" --data "$work/node$n" --join-file "$work/join$n" > "$work/worker$n.log" 2>&1 & pids+=("$!")
done
bun web/tests/browser.ts "$work"
if KINO_WORKER_PKI_PROVIDER=vault KINO_VAULT_ADDR='' target/debug/kino-server --bind 127.0.0.1:0 --worker-bind 127.0.0.1:0 >/dev/null 2>&1;then exit 1;fi

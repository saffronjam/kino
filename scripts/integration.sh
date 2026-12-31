#!/usr/bin/env bash
set -euo pipefail
umask 077
work=$(mktemp -d)
export KINO_DATA="$work/server" KINO_MEDIA="$work/media" KINO_ORIGIN=http://localhost:3088 KINO_BIND=127.0.0.1:3088 KINO_WORKER_BIND=127.0.0.1:7448 KINO_WORKER_URL=https://localhost:7448 KINO_SERVER=http://localhost:3088
export KINO_WORKER_PKI_PROVIDER=builtin KINO_SECRET_KEY="$(openssl rand -hex 32)" TMDB_TOKEN=''
unset OPENSUBTITLES_API_KEY OPENSUBTITLES_USERNAME OPENSUBTITLES_PASSWORD KINO_SHARED_MEDIA
mkdir -p "$KINO_MEDIA/Films" "$KINO_MEDIA/Shows/Island"
pids=()
cleanup(){
 local result=$?
 for pid in "${pids[@]}";do kill "$pid" 2>/dev/null || true;done
 wait || true
 if ((result));then tail -n 16 "$work"/*.log;fi
 rm -rf "$work"
}
trap cleanup EXIT
ffmpeg -v error -f lavfi -i testsrc2=s=1280x720:r=24 -f lavfi -i sine -t 25 -c:v libx264 -preset ultrafast -threads 5 -c:a aac "$KINO_MEDIA/Films/Summer (2026).mp4"
printf '1\n00:00:00,000 --> 00:00:15,000\nMy test subtitle\n' > "$KINO_MEDIA/Films/Summer (2026).sv.srt"
ffmpeg -v error -f lavfi -i testsrc2=s=160x90:r=10 -t 120 -c:v libx264 -preset ultrafast -g 10 "$work/segments.mp4"
cat > "$work/chapters" <<'EOF'
;FFMETADATA1
[CHAPTER]
TIMEBASE=1/1000
START=1000
END=24000
title=Opening
[CHAPTER]
TIMEBASE=1/1000
START=48000
END=71000
title=Credits
EOF
ffmpeg -v error -stream_loop 2 -i "$KINO_MEDIA/Films/Summer (2026).mp4" -i "$KINO_MEDIA/Films/Summer (2026).sv.srt" \
 -i "$work/chapters" -map_chapters 2 -map 0 -map 1:s:0 -c:v copy -c:a ac3 -c:s srt -metadata:s:s:0 language=eng "$KINO_MEDIA/Shows/Island/Island.S01E03.mkv"
target/debug/kino-server bootstrap > "$work/url"
target/debug/kino-server > "$work/server.log" 2>&1 & pids+=("$!")
for _ in {1..100}; do if curl -sf "$KINO_ORIGIN/" >/dev/null;then break;fi;sleep .1;done
kill -0 "${pids[0]}"
for n in 1 2;do
 target/debug/kino-server join-token > "$work/join$n"
 args=()
 if [[ $n == 2 ]]; then args+=(--shared "$KINO_MEDIA"); fi
 target/debug/kino-worker --name "Worker$n" --data "$work/node$n" --join-file "$work/join$n" "${args[@]}" > "$work/worker$n.log" 2>&1 & pids+=("$!")
done
bun web/tests/browser.ts "$work"
kill -TERM "${pids[@]}"
for pid in "${pids[@]}"; do wait "$pid"; done
pids=()
bun web/tests/diagnostics.ts "$work"
echo 'Server and workers accepted SIGTERM and exited cleanly'
if KINO_DATA="$work/invalid-provider" KINO_WORKER_PKI_PROVIDER=vault KINO_VAULT_ADDR=http://localhost \
 timeout 10 target/debug/kino-server --bind 127.0.0.1:0 --worker-bind 127.0.0.1:0 > "$work/invalid.log" 2>&1;then exit 1;fi
grep -q 'Expected Vault HTTPS origin' "$work/invalid.log"
echo 'Invalid PKI configuration rejected'

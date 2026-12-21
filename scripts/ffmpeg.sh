#!/usr/bin/env bash
set -euo pipefail
# Monthly build with libx264, NVENC and oneVPL, kept local to this checkout.
version=autobuild-2026-11-30-12-45
name=ffmpeg-n8.1.3-1018-g945159fc5b-linux64-gpl-8.1
digest=3bd3f0fbc19de29dc1ab395ca8539cd4f202d6a95be6a7ff7a8e2ddb966f92da
dest=${1:-.tools/bin}
mkdir -p "$dest"
if [[ -x "$dest/ffmpeg" && -x "$dest/ffprobe" && -f "$dest/$version" ]]; then exit 0; fi
if [[ $(uname -ms) != "Linux x86_64" ]]; then
    echo "Install ffmpeg and ffprobe for your platform and supply KINO_FFMPEG and KINO_FFPROBE" >&2
    exit 1
fi
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
curl -fsSL --retry 3 "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/$version/$name.tar.xz" -o "$temp/tools.tar.xz"
echo "$digest  $temp/tools.tar.xz" | sha256sum -c -
tar -xJf "$temp/tools.tar.xz" -C "$temp" "$name/bin/ffmpeg" "$name/bin/ffprobe"
install -m 755 "$temp/$name/bin/"{ffmpeg,ffprobe} "$dest"
touch "$dest/$version"

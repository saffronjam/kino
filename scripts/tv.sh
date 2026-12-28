#!/usr/bin/env bash
set -euo pipefail
sdk=${TIZEN_SDK_PATH:-"$PWD/.tools/tizen/data"}
export PATH="$sdk/tools:$sdk/tools/ide/bin:$PATH"
mode=$1
profile=$2
host=${3:-}
if [[ $mode == remote || $mode == screenshot ]]; then
  exec bun web/scripts/tv-remote.ts "$mode" "$host" "${4:-}"
fi
for tool in tizen sdb; do
  command -v "$tool" >/dev/null || { echo "Install the Tizen CLI and set TIZEN_SDK_PATH" >&2; exit 1; }
done
if [[ $mode == doctor ]]; then
  tizen security-profiles list
  sdb devices
  exit
fi
out="$PWD/web/dist-tv-package"
mkdir -p "$out"
tizen package -t wgt -s "$profile" -o "$out" -- "$PWD/web/dist-tv"
if [[ $mode == deploy ]]; then
  serial="$host:26101"
  sdb connect "$serial"
  tizen install-permit -s "$serial"
  tizen install -s "$serial" -n Kino.wgt -- "$out"
  tizen run -s "$serial" -p KinoTV0001.Kino
fi

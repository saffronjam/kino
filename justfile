set default-list
set shell := ["bash", "-euo", "pipefail", "-c"]
set positional-arguments
export PATH := justfile_directory() / ".tools/bin" + ":" + env("HOME") + "/.cargo/bin:" + env("HOME") + "/.bun/bin:" + env("PATH")

# Fetch locked dependencies and the verified FFmpeg build for Linux x86-64.
[group('develop')]
setup:
    bash scripts/ffmpeg.sh
    cargo fetch --locked
    cd web && bun install --frozen-lockfile
    mkdir -p .kino/media

# Check the toolchain and exercise the encoders on this machine.
[group('develop')]
doctor:
    rustc --version
    bun --version | grep '^1\.5\.'
    ffmpeg -version | head -n 1
    ffprobe -version | head -n 1
    cargo run -q --locked -p kino-worker -- --probe

# Run Bun, server and worker on loopback. Supply --media PATH to set the folder picker root.
[group('develop')]
[arg('media', long)]
dev media=env('KINO_MEDIA', '.kino/media'):
    bash scripts/dev.sh "$1"

# Print a one-use administrator setup link in this terminal.
[group('identity')]
bootstrap:
    @KINO_ORIGIN="${KINO_ORIGIN:-http://localhost:3000}" cargo run -q --locked -p kino-server -- bootstrap

# Print a one-use recovery link for a named account.
[group('identity')]
recover username:
    @KINO_ORIGIN="${KINO_ORIGIN:-http://localhost:3000}" cargo run -q --locked -p kino-server -- recover "$1"

# Issue a short-lived enrollment token for a worker.
[group('identity')]
join-token:
    @cargo run -q --locked -p kino-server -- join-token

# Serve the embedded web app and API on port 3000 with --media PATH.
[group('run')]
[arg('media', long)]
server media=env('KINO_MEDIA', '.kino/media'): _web
    KINO_BIND="${KINO_BIND:-127.0.0.1:3000}" KINO_ORIGIN="${KINO_ORIGIN:-http://localhost:3000}" cargo run --locked -p kino-server -- --media "$1"

# Connect with --server URL. First use prompts for a token or reads KINO_JOIN_FILE.
[group('run')]
[arg('server', long)]
worker server=env('KINO_SERVER', 'http://localhost:3000'):
    cargo run --locked -p kino-worker -- --server "$1"

# Format both the workspace and web app.
[group('quality')]
fmt:
    cargo fmt --all
    cd web && bun fmt --single-quote --no-semi --print-width=110 src shared tv tests scripts dev.ts index.html package.json tsconfig.json

# Check Rust and TypeScript formatting, types and lints.
[group('quality')]
check:
    cargo fmt --all --check
    cargo clippy --locked --workspace --all-targets -- -D warnings
    cd web && bun check && bun lint src shared tv tests scripts dev.ts && bun fmt --check --single-quote --no-semi --print-width=110 src shared tv tests scripts dev.ts index.html package.json tsconfig.json

# Run unit tests. Include Chromium, WebAuthn and two workers with --integration.
[group('quality')]
[arg('integration', long, value='yes')]
test integration='no':
    cargo test --locked --workspace
    cd web && bun test
    if [[ "$1" == yes ]]; then just _integration; fi

[private]
_integration: _web
    just tv-preview --server http://localhost:3088
    cargo build --locked --workspace
    cd web && PLAYWRIGHT_SKIP_BROWSER_GC=1 bun --bun x playwright install chromium --only-shell
    bash scripts/integration.sh
    if command -v bao >/dev/null; then env -i PATH="$PATH" bash scripts/bao-test.sh; else echo "Skipping optional OpenBao integration (bao unavailable)"; fi

[private]
_web:
    cd web && bun run build

# Create optimized binaries with the latest web app embedded.
[group('release')]
build: _web
    cargo build --locked --workspace --release

# Package both release binaries with FFmpeg using Podman.
[group('release')]
container: build
    podman build --target server -t localhost/kino-server:local .
    podman build --target worker -t localhost/kino-worker:local .

# Capture the README images in Chromium with the bundled UI and sample library.
[group('develop')]
readme: _web
    cd web && PLAYWRIGHT_SKIP_BROWSER_GC=1 bun --bun x playwright install chromium --only-shell
    cd web && bun scripts/capture-readme.ts

# List signing profiles and connected Samsung TVs.
[group('tv')]
tv-doctor:
    bash scripts/tv.sh doctor ''

# Bundle a TV preview with keyboard controls for a local Kino server.
[group('tv')]
[arg('server',long)]
tv-preview server='http://localhost:3000':
    cd web && bun scripts/tv.ts preview "$1"

# Build a Samsung TV app bound to the given HTTPS origin.
[group('tv')]
[arg('server',long)]
tv-build server=env('KINO_TV_SERVER',''):
    cd web && bun scripts/tv.ts samsung "$1"

# Sign a Samsung widget with a local Tizen security profile.
[group('tv')]
[arg('server',long)]
[arg('profile',long)]
tv-package server=env('KINO_TV_SERVER','') profile='kino':
    just tv-build --server "$1"
    bash scripts/tv.sh package "$2"

# Build, sign, install and launch Kino on a TV in Developer Mode.
[group('tv')]
[arg('host',long)]
[arg('server',long)]
[arg('profile',long)]
tv-deploy host server=env('KINO_TV_SERVER','') profile='kino':
    just tv-build --server "$2"
    bash scripts/tv.sh deploy "$3" "$1"

# Control Kino on a Samsung TV from a loopback-only browser view.
[group('tv')]
[arg('host',long)]
[arg('port',long)]
tv-remote host port='':
    bash scripts/tv.sh remote '' "$1" "$2"

# Save a JPEG of the TV app under Pictures/Kino.
[group('tv')]
[arg('host',long)]
[arg('port',long)]
tv-screenshot host port='':
    bash scripts/tv.sh screenshot '' "$1" "$2"

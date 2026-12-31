# Kino

Kino is a browser player for a private media library. The server owns the catalog, accounts, playback decisions and browser traffic. Workers run FFmpeg for individual playback jobs. Source files are read-only.

## Run locally

Use Linux x86-64, a current stable Rust toolchain with rustfmt and Clippy, OpenSSL development headers, pkg-config, Bun 1.5, Bash, curl, xz and a recent just with recipe flags. Run commands from the repository root.

1. Run `just setup` to install locked dependencies and the pinned FFmpeg tools. Run `just doctor` to check the toolchain and probe local devices.
2. Run `just dev` for the default library at `.kino/media/` or `just dev --media PATH` for an existing library. Use a directory separate from server state.
3. In a second terminal run `just bootstrap` once. Open the private link on the same origin, choose a username and create a discoverable passkey. Subsequent sign-ins only need the passkey.
4. Open **Movies** or **Series** and choose **Add folder**. Select a folder under the media root and choose **Use folder**. Kino saves it immediately for the next scan. Choose **Scan** beside a folder under **Administration → Library sources** or **Scan entire library** under **Library jobs**.
5. Open **Profile → Administration → Workers** and enable each permitted device, including software if wanted. Use **Compatibility** to limit codecs. Direct playback works without a worker.
6. Invite viewers under **Users → Create invite**. An optional name helps administrators identify the link under **Pending links**. Renaming it preserves the URL and expiry. The viewer chooses their own username.

Copy invites, recovery links and worker tokens before closing the dialog. Kino shows the value for manual copying only if the browser cannot write to the clipboard. Keep these values private. `just recover USERNAME` issues a one-use link to replace that account's passkeys and close existing sessions.

The default dev origin is `http://localhost:3000`. Bun serves the UI and forwards API traffic to the loopback server on port 8080. The worker connects to port 7443. Restart the dev stack after Rust changes. Run `just` to see all commands.

## Container setup

Run one server with persistent writable storage at `/state` for UID 10001 and a read-only library at `/media`. Set `KINO_ORIGIN` to the browser’s HTTPS origin. Configure the worker endpoint and signing provider before first start as described under **Separate hosts and secrets**.

An empty server shows **Bootstrap required**. Run one of these commands inside the running server container, adjusting the container name or the namespace and deployment name as needed.

- Docker — `docker exec kino-server kino-server bootstrap`
- Kubernetes — `kubectl -n kino exec deploy/kino-server -- kino-server bootstrap`

Open the private link printed in your terminal and register the first administrator passkey. The single-use link expires after 24 hours. Issuing another invalidates the previous one. Keep bootstrap out of startup scripts and deployment logs. A restart with the same state keeps the administrator.

Under **Administration → Workers → Add new worker**, copy a fresh token for each worker. Configure separate persistent storage at `/state` per worker container. Once the worker connects, enable the devices it may use.

## Media and playback

Use the title and year in movie filenames and the series title, first release year, season and episode in episode filenames. For example, with the default media root use

- `.kino/media/Movies/Summer (2026)/Summer (2026).mp4`
- `.kino/media/Movies/Summer (2026)/Summer (2026).sv.srt`
- `.kino/media/Movies/Summer (2026)/Summer (2026).jpg`
- `.kino/media/Series/Island (2024)/Season 01/Island (2024) S01E03.mkv`

The server scans and watches only configured folders. Each folder's type determines whether Kino looks up movies or series. It imports SRT and WebVTT sidecars, extracts embedded text tracks and generates a cover when needed. Seek previews use 160 × 90 frames at ten-second intervals in sheets of 100. Check **Library jobs** for progress and **Review queue** for issues with available files.

The browser reports its capabilities. Auto selects an available format at playback start. Direct play serves byte ranges. Workers can repackage tracks, convert audio or encode H.264 at a selected size. Workers read assigned ranges through gRPC or use a matching read-only `KINO_SHARED_MEDIA` root. They return fragmented MP4 segments to the server. **Activity** shows the processing path and bytes transferred. **Performance** collects samples while Administration is open.

## Source map

`Cargo.toml` defines a Rust workspace under `crates/`. Only the server and worker are executables. They share the other three crates so both ends agree on job messages, hardware capabilities and FFmpeg behavior. `web/` is the browser application with its own Bun lockfile and development server in `web/dev.ts`.

| Path | Responsibility |
| --- | --- |
| `crates/core/src/` | Shared device inventory, limits, identities and host measurements |
| `crates/media/src/` | Filename parsing, ffprobe inspection, FFmpeg commands and runtime hardware tests |
| `crates/protocol/` | Worker RPC contract in `crates/protocol/worker.proto`. The build generates Rust bindings for `crates/protocol/src/` |
| `crates/server/src/` | HTTP API, passkeys, SQLite, scans, providers, worker PKI and scheduling |
| `crates/server/src/stream/` | Worker connections, source reads, segment uploads, renewal and scheduler tests |
| `crates/server/migrations/` | Ordered SQLx schema changes. Add migrations for schema changes |
| `crates/worker/src/` | Worker enrollment, job control, local source proxy and FFmpeg execution |
| `web/src/` | React and TypeScript application, player and admin UI |
| `web/src/assets/` | Bundled integration icons and fallback photo for subtitle previews |
| `web/tests/` | Bun unit tests and Chromium playback tests |
| `web/scripts/capture-readme.ts` | `just readme` captures the built app in Chromium with an isolated sample library and exports the logo and framed images to `docs/images/` |
| `mock/` | Standalone design reference with its own `mock/justfile`. No runtime dependency on this folder |
| `mock/src/`, `mock/tests/` | Simulated playback, layouts, error states and prototype tests |
| `mock/public/`, `mock/public/art/` | Prototype icons and sample artwork |

Generated files live under `target/` for Rust, `web/node_modules/` for Bun dependencies and `web/dist/` for browser output. The prototype has separate `mock/node_modules/` and `mock/dist/` directories. Treat `.kino/` as private, persistent data.

### Asset credits

- README screenshots use sample artwork from `mock/public/art/`. [Artwork sources](mock/artwork.json) list the TMDB image URLs. No live server, account or media directory is used.
- `web/src/assets/lake.jpg` — [Creek and forest at Lake Louise in Banff](https://commons.wikimedia.org/wiki/File:Creek_and_forest_at_Lake_Louise_in_Banff.jpg) by Rschroeder1985, [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
- `web/src/assets/tmdb.svg` — [TMDB logo](https://commons.wikimedia.org/wiki/File:Tmdb.new.logo.svg) by Travis Bell, unchanged, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- `web/src/assets/ffmpeg.svg` — [FFmpeg icon from Simple Icons](https://github.com/simple-icons/simple-icons/blob/develop/icons/ffmpeg.svg) with a green fill.
- `web/src/assets/opensubtitles.svg` — Kino drawing of the [OpenSubtitles mark](https://github.com/opensubtitles/service.subtitles.opensubtitles_by_opensubtitles/blob/master/resources/media/os_logo_512x512.png).

## Checks and packaging

Use Kino-styled dialogs for confirmations and text prompts. Keep the keyboard focus inside each dialog and return it to the opener on dismissal. Use an icon followed by text for action buttons.

Do not use dot separators in Kino UI. Keep technical values like “6 ch” together and give adjacent fields such as the codec and channel count a clear gap. Use spacing, weight, quieter secondary text and aligned columns to distinguish related values, including devices and playback details.

Transition visible state changes smoothly and respect reduced motion. For example, ease the color, background and border of **Problems only** when toggled. Keep current results visible until replacements arrive, hold columns steady and animate expansions and collapses in both directions.

Display dates in local ISO order (YYYY-MM-DD) and times on a 24-hour clock (HH:mm or HH:mm:ss). Use tabular numbers for aligned timestamps. No AM/PM or clock-format preference.

Do not use tooltips anywhere in Kino, including the TV client and prototype. Avoid HTML `title` attributes and SVG `<title>` elements. Give icon controls accessible names with `aria-label`. Show details inline or on request.

Keep recipe descriptions above the commands in `justfile`. Use flags for optional behavior. Update `Cargo.lock` and `web/bun.lock` alongside changes to their respective dependencies. The scripts under `scripts/` handle multi-process setup and cleanup for the recipes.

- `just fmt`, `just check` and `just test` cover formatting, lint, types and unit tests.
- `just test --integration` runs the full local suite. It uses test patterns, virtual passkeys and disposable state. It exercises each usable encoder on the host. Install the `bao` CLI to include the isolated PKI test.
- `just build` bundles `web/dist/` into the release server and builds both Rust executables. `just container` uses Podman and `Containerfile` for separate server and worker images.

| Script | Why it exists |
| --- | --- |
| `scripts/ffmpeg.sh` | `just setup` verifies a pinned download and places FFmpeg and ffprobe in `.tools/bin/` without replacing system tools |
| `scripts/dev.sh` | `just dev` starts the three processes, prepares the local integration key, enrolls a local worker on first use and cleans up on exit |
| `scripts/integration.sh` | Builds disposable media, starts the server and two workers, then runs `web/tests/browser.ts` against both remote ranges and a shared root |
| `scripts/bao-test.sh` | Runs a temporary TLS OpenBao instance to verify audience rejection, JWT rotation and worker certificate issuance |

## Separate hosts and secrets

Use `just server --media PATH` to run the bundled UI and API. For remote use, terminate browser HTTPS at a reverse proxy, set `KINO_ORIGIN` to the exact public origin without a trailing slash and set `KINO_BIND` for the HTTP listener. Set `KINO_WORKER_BIND` and a reachable HTTPS `KINO_WORKER_URL` before first start. The gRPC listener terminates mutual TLS itself. Use the same server state and origin when running identity commands.

Run `just worker --server URL` with the HTTPS **web** origin for enrollment. Use `just join-token` or the Workers page to issue a single-use token valid for ten minutes. The worker prompts privately or reads `KINO_JOIN_FILE`. Each worker needs its own persistent identity directory. Use `KINO_SERVER_CA` for a private HTTPS trust anchor.

Choose the signing provider before first start. The server pins its trust configuration. The default `builtin` provider stores the worker signing key locally. For OpenBao set `KINO_WORKER_PKI_PROVIDER=vault`, `KINO_VAULT_ADDR`, `KINO_VAULT_JWT_FILE` and `KINO_WORKER_CA_FILE`. Use `KINO_VAULT_CACERT` for the OpenBao HTTPS CA. The server rereads the projected JWT for each signing request. The default auth mount and role are `k3s` and `kino-server`. Grant that role update access to `kino-pki/sign/kino-worker` for client certificates with a maximum lifetime of seven days.

Under **Integrations**, each of `TMDB_TOKEN`, `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USERNAME` and `OPENSUBTITLES_PASSWORD` is locked individually when supplied by the environment. Administrators can save the remaining fields in the browser. Test appears once the service has an API key or token. OpenSubtitles can also use a username and password together.

`just dev` generates and reuses a private key at `$XDG_CONFIG_HOME/kino/dev.key` (default `$HOME/.config/kino/dev.key`) unless you provide `KINO_SECRET_KEY`. Other deployments need a persistent 32-byte hex `KINO_SECRET_KEY` supplied separately to enable browser editing. This protects provider values only. SQLite and the local CA files still require private storage.

Back up consistent server state (`KINO_DATA`, default `.kino/server/`) including SQLite, RPC and signing material. Protect the encryption key separately. Keep worker identity data (`KINO_WORKER_DATA`, default `.kino/worker/`) private. Never commit media, state, keys, passkey links or provider credentials.

## Releases

Set the workspace version in `Cargo.toml`, refresh `Cargo.lock` and update both image examples in `docs/self-hosting.md`. Run `just check`, `just test --integration`, `just container` and `actionlint .github/workflows/release.yaml` before tagging. Both binaries support `--version`.

Push an annotated `vX.Y.Z` tag with release notes in its body. The release workflow checks that the tag matches the workspace version, verifies both container entrypoints and publishes matching server and worker packages on GHCR. It then creates a GitHub release draft from the tag body. Check package visibility separately from repository visibility.

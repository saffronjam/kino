# Kino

Kino streams movies and series from a read-only media directory. Sign in with a passkey, browse the library and resume where you stopped. The server delivers compatible files directly. Workers run FFmpeg when playback needs a different container, audio track or video resolution.

## Run locally

On Linux x86-64, install Rust, Bun 1.5, Just, OpenSSL development headers, pkg-config, curl and xz. From the repository root run

```sh
just setup
just dev
```

In a second terminal run `just bootstrap`. Open the private link and create the administrator passkey. Add media under `.kino/media/` or start with `just dev --media PATH`. Enable each encoder you want to use under **Administration → Workers**.

## Containers

Use matching Linux AMD64 images. Each process runs as UID 10001 and needs its own writable, persistent volume at `/state`.

| Image | Purpose |
| --- | --- |
| `ghcr.io/saffronjam/kino-server:v0.0.1` | Serves the browser and API on port 8080. Mount the library read-only at `/media`. |
| `ghcr.io/saffronjam/kino-worker:v0.0.1` | Connects to the server over mutual TLS on port 7443. No inbound port required. |

1. Set `KINO_ORIGIN` to the browser's HTTPS origin and `KINO_WORKER_URL` to the server's HTTPS worker endpoint reachable by workers. Choose the worker CA provider before first start. Keep the server state and the integration encryption key backed up separately.
2. Run `kino-server bootstrap` inside the server container. Treat the single-use link as a credential.
3. In **Administration → Workers**, select **Add new worker**. Set `KINO_SERVER` to the HTTPS web origin and `KINO_JOIN_FILE` to a mounted file containing the one-use token. Give each worker a distinct name and state volume. Remove the token after enrollment.
4. Enable the desired encoders. Workers fetch media ranges over the authenticated connection unless you supply a matching read-only `KINO_SHARED_MEDIA` tree.

## Upgrades

Pin both images to the same release. The worker protocol has no exact version check or cross-version compatibility guarantee. Let active streams finish, back up state and upgrade the server and workers together. Keep each worker's existing volume so it can reconnect with its registered identity. Certificates last seven days and renew automatically while connected and idle. An expired certificate requires a fresh join token and explicit enrollment with `--enroll`.

See [operations and development](AGENTS.md) for storage, PKI and test details.

# Self-hosting Kino

Kino runs on Linux x86-64. The server keeps the catalogue, accounts and playback history. It reads your media without modifying it. Browsers always stream from the server, even when a worker converts the video.

## Docker

This example runs Kino on the same computer as your browser. Set `MEDIA` to an existing folder that UID 10001 can read. For a permanent hostname or an external certificate authority, read [Network and trust](#network-and-trust) before starting the server.

```sh
export MEDIA="$HOME/Videos"
docker run -d --name kino-server \
  -p 127.0.0.1:8080:8080 \
  --mount type=bind,src="$MEDIA",dst=/media,readonly \
  --volume kino-server-state:/state \
  ghcr.io/saffronjam/kino-server:v0.0.13
```

Open [localhost:8080](http://localhost:8080). When the page says **Bootstrap required**, run this once in a private terminal.

```sh
docker exec kino-server kino-server bootstrap
```

Open the printed link in that browser, choose a username and create a passkey. The link can create one administrator and expires after 24 hours. Issuing another invalidates the first.

## From source

Install stable Rust, Bun 1.5, Just, Bash, OpenSSL and its development headers, pkg-config, curl and xz. Run these commands from the repository root.

```sh
just setup
just dev --media "$HOME/Videos"
```

In a second terminal run `just bootstrap`. Open the private link at [localhost:3000](http://localhost:3000) and create the administrator passkey. The development stack includes a local worker. Run `just dev` without a media argument to use `.kino/media/`.

## Install Kino as an app

Open your Kino HTTPS address in the browser on your phone or computer. Use the browser’s install option to launch Kino from its own icon. On an [iPhone](https://support.apple.com/guide/iphone/iph42ab2f3a7/ios), choose **Share → Add to Home Screen** in Safari and turn on **Open as Web App**. On [Android](https://support.google.com/chrome/answer/9658361?hl=en&co=GENIE.Platform%3DAndroid), open Chrome’s menu and choose **Install**.

Kino still needs a connection to your server for the library and playback. If you open it offline, reconnect and select **Try again**.

## Library

Kino scans only the folders you add. Open **Movies** or **Series** and choose **Add folder** to open the picker on that tab with its type selected.

The picker shows the server’s media root (`/media` in the container) as `/`. Open a folder and choose **Use folder**. Subfolders are included. Sources cannot overlap. Hidden folders and symbolic links are skipped.

Manage folders under **Administration → Library sources**. Kino saves each change immediately and picks up new or reclassified files on the next scan. Choose **Scan** beside a folder to scan just that folder and its subfolders. To scan all sources, choose **Administration → Library jobs → Scan entire library**. Removing a source hides its titles and keeps your files and watch history.

Select a warning in the **Health** column to see which paths Kino can’t read. Kino checks again while the page is open, so you can leave the dialog open as you fix permissions. A scan skips inaccessible paths and continues through the rest of the library. Once the warning clears, select **Scan** to pick up any files Kino missed.

Include the year in movie names and the season and episode in series names. Place subtitles beside the video.

```text
Movies/Summer (2026)/Summer (2026).mp4
Movies/Summer (2026)/Summer (2026).sv.srt
Series/Island (2024)/Season 01/Island (2024) S01E03 - Cold Water.mkv
```

In a **Series** source, Kino also understands names like `Island - 003 - Cold Water.mkv`. A season folder supplies the season number. Otherwise Kino counts through regular TMDB seasons in order, skipping specials. Use explicit season and episode numbers when your files follow a different order.

Under **Administration**, check **Library jobs** for scan progress and **Review queue** for issues with available files. After a scan, missing paths disappear from the queue and its count. **Users → Create invite** gives a new viewer a private signup link. Each viewer can adjust playback quality and preview subtitle styles under **Preferences**.

In **Library jobs**, use **Pause** and **Resume** to keep your place. **Cancel** stops the selected scan or refresh, including a paused job, or removes a queued job. Completed changes stay in the library. Other jobs, automatic scans and playback continue. After moving files, scan their new folder to pick them up.

Kino stores each distinct cover and series backdrop once in the server's `artwork/` directory. Library jobs prepare 480, 768 and 1024 pixel widths for tiles. Detail pages use the original. A normal scan repairs missing sizes. Full scans reclaim unused artwork after at least 24 hours. Seek previews and subtitles stay separate.

When upgrading to v0.0.13, allow space for a copy of the existing covers during the one-time import. The first scan builds the smaller images. Existing media and watch history stay in place. Update the Samsung widget alongside the server because the artwork URLs changed.

Local artwork and seek previews work without provider accounts. For optional TMDB and OpenSubtitles credentials, supply a persistent 32-byte hex `KINO_SECRET_KEY` to the server before editing secrets in **Integrations**. Back up the key separately. [Environment settings](../AGENTS.md#separate-hosts-and-secrets) lock individual fields.

Kino uses the name after the episode number when TMDB has no episode title. With TMDB configured, Kino looks up episode names, summaries and stills by season and episode. A filename with an episode name can also distinguish shows with the same title.

If several movies share a title and year, Kino compares the file duration with the listed runtimes. For uncertain matches, open **Review queue → Identify** and select a result by poster, year and runtime. Kino remembers the selected TMDB ID on future scans.

## Workers

A worker runs FFmpeg when playback needs a different container, audio format or video size. The browser reports what it can play. **Auto** chooses a compatible option at the start of playback. The server sends only the source ranges a worker requests. A worker with the same files mounted read-only can use `KINO_SHARED_MEDIA` instead.

For the local Docker example, select **Administration → Workers → Add new worker**. Run the command below and paste the one-use token at the hidden prompt within ten minutes. The containers share a network namespace so they can reach each other on localhost. Each has its own state volume.

```sh
docker run -it --name kino-worker \
  --network container:kino-server \
  --volume kino-worker-state:/state \
  -e KINO_SERVER=http://localhost:8080 \
  -e KINO_WORKER_NAME=local \
  ghcr.io/saffronjam/kino-worker:v0.0.13
```

Detach with Ctrl-P then Ctrl-Q. Under **Workers**, enable the devices Kino may use. The example uses software encoding. Hardware encoding requires passing the device to the worker and making the matching drivers available. Check **Compatibility** for probe results and **Activity** for the playback path of each stream.

For Intel Quick Sync, pass the render device to the worker. For example, add `--device /dev/dri/renderD128 --group-add "$(stat -c %g /dev/dri/renderD128)"` to the worker command on a host with that render node. The image includes both the Intel Media SDK runtime for older GPUs and the newer Intel VPL runtime.

For unattended enrollment, point `KINO_JOIN_FILE` at a mounted file containing a fresh token. Remove the token after registration. Give each worker a distinct name and a private persistent volume writable by UID 10001.

## Network and trust

For other devices, put the web listener on port 8080 behind HTTPS. Set `KINO_ORIGIN` to the exact browser origin, such as `https://kino.example.org`, without a trailing slash. Use this same origin for bootstrap and sign-in.

Remote workers make two outbound connections. They do not need an inbound port.

| Destination | Purpose |
| --- | --- |
| `KINO_SERVER` on the worker | The HTTPS web origin for enrollment. Set `KINO_SERVER_CA` to a mounted CA certificate if the web server uses a private CA. |
| `KINO_WORKER_URL` on the server | The server advertises this address to workers, for example `https://kino.internal.example.org:7443`. Route it directly to the mutual TLS listener. Only workers need access. |

Choose the signing provider before first start. Kino pins the trust configuration in server state. The default provider stores the signing key there. For [OpenBao](../AGENTS.md#separate-hosts-and-secrets), the server authenticates with a JWT and asks OpenBao to sign the worker's certificate. The private key stays on the worker.

## Upgrades

When upgrading from v0.0.5 or earlier, [add your library folders](#library) after restarting the server. Your library stays empty until you choose sources. Keep the same paths relative to the media root to retain watch progress.

Pin both images to the same release. Kino has no exact version check and makes no cross-version compatibility guarantee.

1. Let active streams finish. Back up the server database and identity together. Save each worker’s state and keep a separate backup of the integration encryption key.
2. Replace the server first, keeping its original state volume, origin and trust configuration. Recreate each worker with its own original volume mounted at `/state`.
3. Check that the same workers are online under **Administration → Workers**. Their stored identities let them reconnect without new join tokens.

Worker certificates last seven days and renew automatically while connected and idle. An expired certificate requires a fresh join token and explicit enrollment with `--enroll`. Never share a worker identity between replicas.

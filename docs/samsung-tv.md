# Kino on Samsung TV

This is a locally signed Tizen web app. It requires a Kino server built with the TV pairing API. The v0.0.3 server image predates that API. The app targets Tizen 7 and later. Physical testing used a 65-inch Samsung S90D running Tizen 9.

## Install from source

1. Set up Kino using [the source instructions](self-hosting.md#from-source). Use one HTTPS origin reachable by both your phone and TV. The TV needs to trust its certificate. Deploy the server with the updated web app and database migration before pairing.
2. Install the Tizen CLI, SDB and Samsung TV tooling. Put the commands on your PATH or set `TIZEN_SDK_PATH` to the SDK root. Follow [Samsung’s TV setup](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html) to enable Developer Mode, enter the development computer’s LAN address and restart the TV.
3. Create a [Samsung TV signing profile](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html) named `kino`. Include the TV’s DUID in its distributor certificate. Back up the author certificate and password privately so you can sign updates. The Samsung account is used for signing. Each viewer signs in to Kino separately.
4. Run these commands from the repository root, replacing the example origin and TV address.

```sh
just tv-doctor
just tv-deploy --server https://kino.example.org --host 192.168.1.11
```

The deploy command bundles the selected server origin into the app, signs it with the local profile, connects over SDB, requests installation permission and launches Kino. To use another signing profile, pass `--profile NAME`. You can also supply the origin in `KINO_TV_SERVER`.

- `just tv-build --server https://kino.example.org` creates the unsigned app under `web/dist-tv/`.
- `just tv-package --server https://kino.example.org` builds and signs `web/dist-tv-package/Kino.wgt` without installing it. Keep the signed package private.
- Repeat the deploy command with the same author certificate to update the app.

## Pair a viewer

Scan the TV’s QR code with your phone’s camera to open Kino. If you already have Kino open, choose **Profile → Account → Connect a TV**. Tap **Scan QR** on your phone or enter the code manually.

Sign in with a passkey if prompted. Check that the eight characters match your TV, then select **Approve TV**. The code expires after five minutes. Select **Try again** on the TV for a fresh code.

The TV shares your library, playback history and subtitle preferences. It has viewer access even when an administrator pairs it. Use **Account → Connected TVs** in the browser to rename a TV or disconnect it and stop playback. You can also disconnect from the TV’s account page.

On TVs with local storage available, Kino keeps up to 512 recently used covers (64 MiB total) across restarts. Kino requests small images for episode rows and selects larger sizes for the mosaic. The cache key includes the image content and size. Replacing a cover updates it automatically. Returning to the last series also reuses its visible episode rows while Kino remains in memory. Kino checks the pairing before reading the cache and clears it when it detects a disconnect.

## Playback diagnostics

To investigate a playback problem, note the title, position and time. In the browser, open **Administration → Playback history**, filter by **Samsung TV** and select the TV session in the timeline. Expand an error for its recognized AVPlay code and any later playback signal. Track changes and an advancing playhead cannot confirm what came out of the speakers. Pausing and resuming from the saved position on another device keeps both sessions together.

## Preferences

Select the person icon, then press Down. Choose playback quality, preferred subtitles or any subtitle appearance setting with OK. The preview shows the selected style on a dark or bright scene. Use Left and Right on sliders, including the red, green and blue controls for custom colors. OK applies a choice to the preview and Back cancels the current edit.

**Save preferences** saves to the paired viewer’s profile. On servers that only support reading preferences, including v0.0.4, **Save on this TV** keeps changes on the TV until you disconnect. After upgrading the server, choose **Save preferences** to share those changes with the viewer’s other devices.

## Remote controls

| Control | Action |
| --- | --- |
| Left / Right in the top bar | Switch sections immediately |
| Down or OK in the top bar | Enter the current section |
| Click Search or press OK on it | Start typing in the search field |
| Arrows, then OK | Focus a tile and open it |
| Hold OK on a tile | Open actions for the movie, episode or series. Choose the menu beside a season to update the whole season |
| Play/Pause | Play a focused movie or episode, then pause or resume |
| Up during playback | Focus the timeline. If the controls are hidden and **Next episode** is visible, focus that instead |
| Up from the timeline | Focus **Next episode** when available. Otherwise hide the controls, even while paused |
| Left / Right with controls hidden | Reveal the timeline without changing the playback position |
| Left / Right on the timeline | Tap for 10 seconds. Hold to increase the step to 30 seconds, then a minute. The time above the cursor shows the total change |
| Down during playback | Focus the playback buttons for subtitles, quality, audio and stream details |
| Back | Close the open menu, leave playback or go back a page. At Home, send Kino to the background for a quick return |
| Hold Back | Close Kino completely |

Keeping focus on a movie or episode for half a second starts preparation when capacity is available. Opening its details requests preparation immediately. **Play** or **Resume** uses the prepared stream if the settings and position still match.

When **Skip intro** appears, press OK to skip the opening once the controls hide. Reveal the controls to bring it back while at least eight seconds remain. **Next episode** can appear during detected credits. It disappears for a scene after those credits.

During the last 20 seconds of an episode, **Next episode** shows the next available episode in season order and takes focus. Press OK to finish the current episode and start the next one immediately. Press Down to return to the timeline, or Right then OK on **×** to cancel autoplay and return to the episode list when playback ends. Pausing also pauses the countdown.

The last available episode returns you to **Series**. A movie returns you to its details page.

Open **Info** during playback to check the player, source and output formats. Press OK again to lock the panel on screen. It moves down when the controls hide and dims slightly during playback. Select **Info** once more to close it. For transcoded streams, Kino also shows the encoder, processing speed and server buffer. The TV buffer appears when the player reports it.

## View the TV from your computer

With Developer Mode enabled, run this from the computer registered on the TV

```sh
just tv-remote --host 192.168.1.11
```

Open [the local remote](http://127.0.0.1:3974) on that computer. Use the directional pad, Enter, Back and Play/Pause to operate Kino. You can also click the picture or use the arrow keys, Enter, Escape and Space. **Save screenshot** downloads the displayed frame. The view refreshes a few times a second and only covers Kino. Samsung menus and native video may be absent.

To save a JPEG to your Pictures folder from the terminal, use `just tv-screenshot --host 192.168.1.11`.

Both commands remember the last inspector port for each TV. They check that Kino is still there before reconnecting. Running the remote command again shows the local address if it is already running.

If there is no saved session, the commands launch Kino in debug mode. Close Kino first if you opened it normally on the TV. To attach to a session started elsewhere, append `--port` and its inspector port once.

Keep pairing codes and QR screenshots private. Stop the local remote with Ctrl+C and hold Back in Kino on the TV to end the debug session.

## Development

Run `just dev` and `just tv-preview`, then open `web/dist-tv-preview/index.html` in Chromium on that computer. The preview uses a separate device session. Use the arrow keys, Enter, Escape and Space. The preview accepts loopback HTTP. Installable builds require HTTPS.

- `web/tv/platforms/platform.ts` defines the remote, storage, lifecycle and playback interfaces. Samsung-specific keys, display capabilities and AVPlay calls live under `web/tv/platforms/samsung/`.
- `web/tv/session.ts` requests streams, handles playback changes, reports progress and follows worker failover. AVPlay handles native playback. For precise seeks inside direct H.264 MP4 and MKV files the Samsung adapter tries HTML video first. The server can remux or transcode when the TV cannot open a direct stream.
- `crates/server/src/tv.rs` limits cross-origin requests to the TV API. The QR code contains the short approval code. A separate device secret redeems approval. The app keeps its 15-minute bearer token in memory and stores a rotating refresh token locally. Sessions expire after 90 days without refresh. Media URLs grant access to one active stream. Exclude these URLs from proxy access logs.
- `just test --integration` runs the browser preview against a temporary server and workers, including access checks, navigation, playback, seeking and disconnection. To verify a physical TV, deploy, pair, switch sections with the remote, resume a title, try 480p with a worker enabled, check subtitles, and disconnect the TV from the browser.

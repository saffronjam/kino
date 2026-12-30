import { build } from 'esbuild'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'

const [mode, server] = process.argv.slice(2)
const preview = mode === 'preview'
if (!server || !['samsung', 'preview'].includes(mode))
  throw Error('Provide a Kino server origin with --server https://kino.example.org')
const origin = new URL(server)
if (
  server !== origin.origin ||
  !(
    origin.protocol === 'https:' ||
    (preview && origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname))
  )
)
  throw Error('Use an HTTPS origin without a trailing slash. Preview also accepts loopback HTTP.')
const out = preview ? 'dist-tv-preview' : 'dist-tv'
rmSync(out, { force: true, recursive: true })
mkdirSync(out)
// Packaged file: pages can load local classic scripts without an ES module server.
copyFileSync('node_modules/hls.js/dist/hls.min.js', out + '/hls.min.js')
copyFileSync('node_modules/hls.js/LICENSE', out + '/hls.LICENSE.txt')
await build({
  entryPoints: ['tv/main.tsx'],
  bundle: true,
  format: 'iife',
  target: 'chrome94',
  minify: true,
  jsx: 'automatic',
  outfile: out + '/app.js',
  loader: { '.woff2': 'file', '.jpg': 'file' },
  legalComments: 'external',
  define: {
    'process.env.NODE_ENV': '"production"',
    KINO_ORIGIN: JSON.stringify(server),
    KINO_SAMSUNG: String(!preview),
  },
})
writeFileSync(
  out + '/index.html',
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=1920">
<title>Kino</title><link rel="stylesheet" href="app.css">
<link rel="preload" href="app.js" as="script">
${preview ? '' : '<script src="$WEBAPIS/webapis/webapis.js"></script>'}
</head><body><div id="root"></div><script src="app.js"></script></body></html>`,
)
if (!preview) {
  const version = (await Bun.file('../Cargo.toml').text()).match(/^version = "(\d+\.\d+\.\d+)"/m)?.[1]
  if (!version) throw Error('Missing workspace version')
  copyFileSync('tv/icon.png', out + '/icon.png')
  writeFileSync(
    out + '/config.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="https://kino.local/tv" version="${version}" viewmodes="maximized">
  <tizen:application id="KinoTV0001.Kino" package="KinoTV0001" required_version="7.0"/>
  <content src="index.html"/>
  <name>Kino</name>
  <icon src="icon.png"/>
  <access origin="${server}" subdomains="false"/>
  <tizen:privilege name="http://tizen.org/privilege/internet"/>
  <tizen:privilege name="http://tizen.org/privilege/tv.inputdevice"/>
  <tizen:profile name="tv-samsung"/>
  <tizen:setting screen-orientation="landscape" background-support="disable" context-menu="disable" encryption="disable" install-location="auto" hwkey-event="enable"/>
</widget>`,
  )
}
console.log('Built ' + out + ' for ' + server)

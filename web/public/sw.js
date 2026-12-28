// Keep the library and all API traffic on the network. Only replace a failed
// app launch, without caching an authenticated response or a pairing link.
self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.mode !== 'navigate' || request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname !== '/') return
  event.respondWith(
    fetch(request).catch(
      () =>
        new Response(
          `<!doctype html><html lang="en"><meta charset="utf-8">
          <meta name="viewport" content="width=device-width,initial-scale=1">
          <title>Kino is offline</title>
          <style>
            body{margin:0;background:#101012;color:#faf9f7;font:16px system-ui;min-height:100dvh;
              display:grid;place-items:center;text-align:center}
            p{color:#c5c6cc;margin:0 20px 28px}
            a{display:inline-block;background:#ffc261;color:#101012;padding:12px 24px;
              border-radius:40px;text-decoration:none;font-weight:600}
          </style>
          <main><h1>Kino is offline</h1><p>Check your connection to the server.</p>
          <a href="/">Try again</a></main></html>`,
          { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
        ),
    ),
  )
})

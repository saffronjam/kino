import index from './index.html'
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: Number(Bun.env.KINO_DEV_PORT || 3000),
  development: { hmr: true },
  idleTimeout: 60,
  routes: {
    '/': index,
    ...Object.fromEntries(
      Array.from(new Bun.Glob('*').scanSync('public'), (file) => [
        '/' + file,
        () => new Response(Bun.file('public/' + file)),
      ]),
    ),
    '/api/*': async (req) => {
      const url = new URL(req.url)
      const headers = new Headers(req.headers)
      headers.delete('host')
      headers.delete('connection')
      headers.set('accept-encoding', 'identity')
      try {
        return await fetch('http://127.0.0.1:8080' + url.pathname + url.search, {
          method: req.method,
          headers,
          body: req.body,
          redirect: 'manual',
          signal: req.signal,
        })
      } catch {
        return Response.json({ error: 'Kino server is offline' }, { status: 502 })
      }
    },
  },
})
console.log('Kino is at http://localhost:' + server.port)

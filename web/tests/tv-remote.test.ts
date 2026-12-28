import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('TV commands reuse a verified inspector and replace a stale port through SDB', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kino-remote-'))
  let active = true
  let connections = 0
  const tv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, server) {
      const { pathname, host } = new URL(request.url)
      if (pathname === '/json/list')
        return Response.json([
          {
            title: active ? 'Kino' : 'Different app',
            url: 'file:///index.html',
            webSocketDebuggerUrl: 'ws://' + host + '/devtools/page/kino',
          },
        ])
      if (pathname === '/devtools/page/kino' && server.upgrade(request)) return
      return new Response(null, { status: 404 })
    },
    websocket: {
      open() {
        connections++
      },
      message(socket, data) {
        const { id, method } = JSON.parse(String(data))
        if (method === 'Page.captureScreenshot')
          socket.send(JSON.stringify({ id, result: { data: btoa('frame') } }))
      },
    },
  })
  const log = join(dir, 'calls')
  writeFileSync(
    join(dir, 'sdb'),
    `#!/bin/sh
echo "$1" >> "$HOME/calls"
if [ "$1" = connect ]; then exit 0; fi
if [ "$FAIL" = yes ]; then echo "device offline" >&2; exit 1; fi
echo 'successfully launched pid = 1234 with debug 1 port: ${tv.port}'
`,
    { mode: 0o700 },
  )
  const run = async (port = '', fail = false) => {
    const task = Bun.spawn(
      [process.execPath, join(import.meta.dir, '../scripts/tv-remote.ts'), 'screenshot', '127.0.0.1', port],
      {
        env: {
          ...process.env,
          PATH: dir + ':' + process.env.PATH,
          HOME: dir,
          XDG_CACHE_HOME: dir,
          FAIL: fail ? 'yes' : 'no',
        },
        stderr: 'pipe',
        stdout: 'pipe',
      },
    )
    return { code: await task.exited, error: await new Response(task.stderr).text() }
  }
  try {
    expect(await run(String(tv.port))).toEqual({ code: 0, error: '' })
    expect(await run('', true)).toEqual({ code: 0, error: '' })
    expect(connections).toBe(2)
    expect(Bun.file(log).size).toBe(0)
    active = false
    expect((await run(String(tv.port))).error).toContain('No Kino inspector')
    expect(Bun.file(log).size).toBe(0)
    const stale = await run('', true)
    expect(stale.code).toBe(1)
    expect(stale.error).toContain('device offline')
    expect(stale.error).not.toContain('at launch')
    expect(connections).toBe(2)
    expect(readFileSync(log, 'utf8')).toBe('connect\n-s\n')
    active = true
    const cache = join(dir, 'kino/tv/127.0.0.1.port')
    writeFileSync(cache, 'invalid')
    expect((await run()).code).toBe(0)
    expect(connections).toBe(3)
    expect(readFileSync(cache, 'utf8')).toBe(String(tv.port))
    expect(readFileSync(log, 'utf8')).toBe('connect\n-s\nconnect\n-s\n')
  } finally {
    await tv.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

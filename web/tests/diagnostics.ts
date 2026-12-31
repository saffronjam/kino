// Check files after clean shutdown, including any events still queued when
// the last player closed.
import assert from 'node:assert/strict'

const root = process.argv[2]
async function read(dir: string) {
  const text = await Bun.file(root + '/' + dir + '/logs/playback.jsonl').text()
  assert(!/https?:|\/api\/|\/media\/|\.mkv|\.mp4\?/.test(text))
  return text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}
const server = await read('server')
const workers = [...(await read('node1')), ...(await read('node2'))]
for (const entry of [...server, ...workers]) {
  assert(entry.playout && entry.job && entry.time_ms && entry.event)
}
assert(server.some((e) => e.event === 'source_read' && e.data.bytes > 0))
assert(server.some((e) => e.event === 'upload' && e.data.bytes > 0))
assert(
  server.some(
    (e) =>
      e.event === 'late_heartbeat' &&
      server.some((play) => play.event === 'stop' && play.job === e.job && play.playout === e.playout),
  ),
)
for (const code of ['MEDIA_ERR_DECODE', 'PLAYER_ERROR_NOT_SUPPORTED_AUDIO_CODEC', 'fragLoadError'])
  assert(
    server.some((e) => e.event === 'client' && e.data.code === code),
    'Missing diagnostic ' + code,
  )
const assignments = server.filter((e) => e.event === 'assign')
for (const entry of workers) {
  assert(
    assignments.some((e) => e.job === entry.job && e.playout === entry.playout),
    'unlinked worker event',
  )
}
assert(workers.some((e) => e.event === 'published'))
assert(server.some((e) => e.event === 'delivery' && e.data.file === 'original' && e.data.bytes > 0))
assert(server.some((e) => e.event === 'delivery' && e.data.file.endsWith('.m4s') && e.data.bytes > 0))
const sessions = Map.groupBy(server, (e) => e.playout)
assert(
  [...sessions.values()].some((events) => {
    const actions = events.filter((e) => e.event === 'client').map((e) => e.data.kind)
    return (
      actions.includes('seek') &&
      actions.includes('quality') &&
      actions.includes('playing') &&
      new Set(events.filter((e) => e.event === 'play').map((e) => e.job)).size >= 3
    )
  }),
  'browser lost playout across a quality switch and seek',
)
assert(
  [...sessions.values()].some(
    (events) =>
      events.some((e) => e.event === 'play' && e.data.tv) &&
      events.some((e) => e.event === 'client' && e.data.kind === 'html'),
  ),
  'unlinked TV playback',
)
assert(
  [...sessions.values()].some(
    (events) => new Set(events.filter((e) => e.event === 'assign').map((e) => e.data.worker)).size > 1,
  ),
  'unlinked failover',
)
console.log('Playout correlation across TV, browser, transfers, seeks and worker failover passed')

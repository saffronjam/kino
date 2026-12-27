export type Usage = {
  cpu: number
  memory: number
  total: number
  read: number
  received: number
  sent: number
  gpu: { id: string; encode: number | null; decode: number | null }[]
}

// Undefined is pending. Null means the device did not report this measurement.
export type Metrics = {
  cpu: number
  memory: number
  speed: number
  buffer: number
  encode: number | null
  decode: number | null
  out?: number | null
  incoming?: number | null
  read?: number | null
}
export type Sample = { time: number; nodes: Partial<Record<string, Metrics>> }
export type Window = { first: number; last: number }
type Point = { time: number; values: Metrics; gap: boolean }

// The stream normally updates every two seconds. Don't extrapolate through outages.
const maxInterval = 5

export function measurements(
  curr: Usage,
  prev: Usage | undefined,
  seconds: number,
  jobs: { speed: number; buffer: number }[],
): Metrics {
  function gpu(key: 'encode' | 'decode') {
    const values = curr.gpu.map((device) => device[key]).filter((v) => v !== null)
    return values.length ? Math.max(...values) : null
  }
  function rate(key: 'sent' | 'received' | 'read', scale: number) {
    // The Rust monitor starts with an empty snapshot until its first system sample.
    if (!prev?.total || seconds <= 0 || seconds > maxInterval) return undefined
    const delta = curr[key] - prev[key]
    return delta < 0 ? null : (delta * scale) / seconds / 1e6
  }
  return {
    cpu: curr.cpu,
    memory: curr.memory / 1e9,
    encode: gpu('encode'),
    decode: gpu('decode'),
    speed: jobs.reduce((n, job) => n + job.speed, 0),
    buffer: Math.max(0, ...jobs.map((job) => job.buffer)),
    out: rate('sent', 8),
    incoming: rate('received', 8),
    read: rate('read', 1),
  }
}

type Stat = { sum: number; peak: number; count: number }
export function sampleWindow({ first, last }: Window, samples: Sample[], node: string) {
  const stats: Partial<Record<keyof Metrics, Stat>> = {}
  const points: Point[] = []
  // Inspect the entire selected interval for statistics, but bound the SVG size.
  let end = samples.length - 1
  while (end >= 0 && samples[end].time > last) end--
  let start = end + 1
  while (start > 0 && samples[start - 1].time >= first) start--
  const stride = Math.max(1, Math.ceil((end - start) / 300))
  let gap = false
  for (let i = start; i <= end; i++) {
    const { time, nodes } = samples[i]
    const values = nodes[node]
    if (!values) {
      gap = true
      continue
    }
    if (i > start && time - samples[i - 1].time > maxInterval) gap = true
    for (const key of Object.keys(values) as (keyof Metrics)[]) {
      const value = values[key]
      if (value == null) continue
      const row = (stats[key] ??= { sum: 0, peak: 0, count: 0 })
      row.sum += value
      row.peak = Math.max(row.peak, value)
      row.count++
    }
    if ((end - i) % stride === 0 || i === start) {
      points.push({ time, values, gap })
      gap = false
    }
  }
  return { points, stats, current: end >= start ? samples[end].nodes[node] : undefined }
}

// Close each filled area at the first and last real sample, leaving missing history blank.
export function seriesPaths(
  points: Point[],
  key: keyof Metrics,
  x: (time: number) => number,
  y: (value: number) => number,
) {
  const segments: { left: string; right: string; path: string }[] = []
  let current: (typeof segments)[number] | undefined
  for (const point of points) {
    const value = point.values[key]
    if (point.gap || value == null) current = undefined
    if (value == null) continue
    const px = (x(point.time) * 1000).toFixed(2)
    const coords = px + ' ' + y(value).toFixed(2)
    if (!current) {
      current = { left: px, right: px, path: 'M' + coords }
      segments.push(current)
    } else {
      current.path += 'L' + coords
      current.right = px
    }
  }
  return segments.filter((s) => s.left !== s.right)
}

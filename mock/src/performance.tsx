import { useState, useRef, useMemo, useEffect, type PointerEvent } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Clock3,
  Columns2,
  Expand,
  Minimize2,
  RefreshCw,
  RotateCcw,
  Settings2,
  ZoomOut,
} from 'lucide-react'
import { measures, displayTime, type Machine, type Metrics } from './samples'
import { Dropdown } from './dropdown'
import { move, useSetting } from './settings'
import { Toggle } from './toggle'
import './performance.css'

type Key = keyof Metrics
type Series = { key: Key; name: string; color: string; unit: string }
const accent = 'var(--accent)',
  blue = '#7abaff',
  mint = '#5fdfb6',
  lilac = '#b5a0ff'
const panels: { name: string; lines: Series[] }[] = [
  {
    name: 'Network throughput',
    lines: [
      { key: 'out', name: 'Total out', color: accent, unit: 'Mbps' },
      { key: 'living', name: 'Living room', color: blue, unit: 'Mbps' },
      { key: 'desktop', name: 'Desktop', color: mint, unit: 'Mbps' },
    ],
  },
  { name: 'CPU utilization', lines: [{ key: 'cpu', name: 'CPU', color: lilac, unit: '%' }] },
  {
    name: 'GPU utilization',
    lines: [
      { key: 'encode', name: 'Encode', color: mint, unit: '%' },
      { key: 'decode', name: 'Decode', color: blue, unit: '%' },
    ],
  },
  { name: 'Memory', lines: [{ key: 'memory', name: 'Used', color: blue, unit: 'GB' }] },
  {
    name: 'Disk throughput',
    lines: [
      { key: 'read', name: 'Read', color: accent, unit: 'MB/s' },
      { key: 'write', name: 'Write', color: lilac, unit: 'MB/s' },
    ],
  },
  {
    name: 'Transcoding',
    lines: [
      { key: 'speed', name: 'Speed', color: mint, unit: '×' },
      { key: 'buffer', name: 'Buffer', color: accent, unit: 's' },
    ],
  },
]
const ranges: Record<string, number> = {
  '1 min': 60,
  '5 min': 300,
  '15 min': 900,
  '1 hour': 3600,
  '6 hours': 21600,
  '24 hours': 86400,
}
const refreshes = ['2s', '5s', '15s', '30s', 'Paused']
const defaults = {
  order: panels.map((_, i) => i),
  hidden: [] as number[],
  wide: [] as number[],
  muted: [] as Key[],
}
type Layout = typeof defaults
type Window = { first: number; last: number }
type Props = { machine: Machine; tick: number; start: number; loads: { tick: number; load: number }[] }
function flip<T>(items: T[], value: T) {
  return items.includes(value) ? items.filter((v) => v !== value) : [...items, value]
}
function fixed(value: number) {
  return value.toFixed(1)
}
function localDate(ms: number) {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}

function sampleWindow({ first, last }: Window, machine: Machine, loads: Props['loads']) {
  const stats = {} as Record<Key, { sum: number; peak: number; current: number }>
  const steps = Math.min(300, last - first)
  const points: Metrics[] = []
  let job = -1
  for (let i = first; i <= last; i++) {
    while (job + 1 < loads.length && loads[job + 1].tick <= i) job++
    const data = measures(i, machine, loads[job]?.load ?? 0)
    for (const key of Object.keys(data) as Key[]) {
      const row = (stats[key] ??= { sum: 0, peak: 0, current: 0 })
      row.sum += data[key]
      row.peak = Math.max(row.peak, data[key])
      row.current = data[key]
    }
    if (i === first + Math.round((points.length * (last - first)) / steps)) points.push(data)
  }
  return { points, stats, count: last - first + 1 }
}

function DateRange({
  start,
  window,
  now,
  apply,
  close,
}: {
  start: number
  window: Window
  now: number
  apply: (v: Window) => void
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  const [from, setFrom] = useState(localDate(start + window.first * 2000))
  const [to, setTo] = useState(localDate(start + window.last * 2000))
  const first = Math.round((Date.parse(from) - start) / 2000)
  const last = Math.round((Date.parse(to) - start) / 2000)
  const valid = first >= now - 43200 && last <= now && last - first >= 2
  return (
    <dialog className="range-dialog" aria-label="Custom time range" onCancel={close} ref={ref}>
      <h2>Custom time range</h2>
      <label>
        From
        <input type="datetime-local" step="1" value={from} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label>
        To
        <input type="datetime-local" step="1" value={to} onChange={(e) => setTo(e.target.value)} />
      </label>
      <small className={valid ? '' : 'warning'}>
        Choose at least four seconds within the last 24 hours. Times are local.
      </small>
      <div>
        <button onClick={close}>Cancel</button>
        <button className="admin-button save-action" disabled={!valid} onClick={() => apply({ first, last })}>
          Apply
        </button>
      </div>
    </dialog>
  )
}

export function Performance({ machine, tick, start, loads }: Props) {
  const [layout, save] = useSetting('charts.' + machine.name, defaults)
  const [range, setRange] = useSetting('chartRange', '5 min')
  const [refresh, rate] = useState(refreshes[0])
  const [edit, customize] = useState(false)
  const [full, expand] = useState<number>()
  const [date, dates] = useState<number>()
  const [custom, zoom] = useState<Window>()
  const [cursor, inspect] = useState<number>()
  const [anchor, drag] = useState<number>()
  const [snapshot, sample] = useState(tick)
  const latest = useRef(tick)
  latest.current = tick
  useEffect(() => {
    if (refresh === 'Paused' || refresh === '2s' || custom) return
    const id = setInterval(() => sample(latest.current), parseInt(refresh) * 1000)
    return () => clearInterval(id)
  }, [refresh, custom])
  useEffect(() => {
    if (refresh === '2s' && !custom) sample(tick)
  }, [tick, refresh, custom])
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        expand(undefined)
        customize(false)
        drag(undefined)
      }
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [])
  const [held, hold] = useState<number>()
  const last = held ?? snapshot
  const view = custom ?? { first: last - ranges[range] / 2, last }
  const { points, stats, count } = useMemo(
    () => sampleWindow(view, machine, loads),
    [view.first, view.last, machine, loads],
  )
  const steps = points.length - 1
  const visible = layout.order.filter((i) => !layout.hidden.includes(i))
  const timeAt = (x: number) => start + 2000 * (view.first + x * (view.last - view.first))
  const timestamp = (x: number) => displayTime(timeAt(x))
  const index = cursor === undefined ? undefined : Math.round(cursor * steps)
  function leave() {
    inspect(undefined)
    drag(undefined)
    hold(undefined)
  }
  function show(span?: Window) {
    leave()
    zoom(span)
    dates(undefined)
    if (!span && refresh !== 'Paused') sample(tick)
  }
  function position(e: PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
  }
  function update(patch: Partial<Layout>) {
    save({ ...layout, ...patch })
  }
  function chart(i: number) {
    const { name, lines } = panels[i]
    const enabled = lines.filter((line) => !layout.muted.includes(line.key))
    const units = [...new Set(enabled.map((l) => l.unit))]
    const max = (unit: string) => {
      if (unit === '%') return 100
      if (unit === 'GB') return machine.memory
      const peak = Math.max(...enabled.filter((l) => l.unit === unit).map((l) => stats[l.key].peak))
      const step = unit === '×' ? 2 : peak > 50 ? 20 : peak > 10 ? 8 : 4
      return Math.max(1, Math.ceil((peak * 1.04) / step)) * step
    }
    const scales = units.map(max)
    const y = (line: Series, v: number) => 100 - (100 * v) / scales[units.indexOf(line.unit)]
    const wide = layout.wide.includes(i)
    const large = full === i
    return (
      <section
        key={i}
        className={'monitor admin-box' + (wide ? ' wide' : '') + (large ? ' expanded' : '')}
        aria-label={name}
      >
        <div className="chart-head">
          <h3>{name}</h3>
          <span>
            {i === 3
              ? machine.memory + ' GB total'
              : i === 5
                ? machine.sessionEncoder + ' · H.264'
                : units.join(' / ')}
          </span>
          <button
            title={large ? 'Collapse' : 'Expand'}
            aria-label={(large ? 'Collapse ' : 'Expand ') + name}
            onClick={() => {
              expand(large ? undefined : i)
              customize(false)
              leave()
            }}
          >
            {large ? <Minimize2 size={16} /> : <Expand size={15} />}
          </button>
        </div>
        <div
          className={'plot' + (units.length === 2 ? ' dual' : '')}
          role="group"
          aria-label={'Inspect ' + name}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault()
              hold(last)
              inspect(
                Math.max(0, Math.min(steps, (index ?? steps) + (e.key === 'ArrowLeft' ? -1 : 1))) / steps,
              )
            }
            if (e.key === 'Escape') leave()
          }}
          onBlur={leave}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            hold(last)
            drag(position(e))
            inspect(position(e))
          }}
          onPointerMove={(e) => {
            hold(last)
            inspect(position(e))
          }}
          onPointerLeave={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) leave()
          }}
          onPointerCancel={leave}
          onPointerUp={(e) => {
            const end = position(e)
            if (anchor !== undefined && Math.abs(end - anchor) > 0.025) {
              const first = Math.round(view.first + Math.min(anchor, end) * (count - 1))
              const last = Math.round(view.first + Math.max(anchor, end) * (count - 1))
              if (last - first >= 2) show({ first, last })
            }
            drag(undefined)
          }}
        >
          {[0, 1, 2, 3, 4].map((v) => (
            <div key={v} className="gridline" style={{ bottom: v * 25 + '%' }}>
              {scales.map((s, k) => (
                <span key={k} style={{ color: units.length > 1 ? enabled[k].color : undefined }}>
                  {+((v * s) / 4).toFixed(1)}
                </span>
              ))}
            </div>
          ))}
          <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
            {enabled.map((line) => {
              const path = points
                .map(
                  (point, j) =>
                    (j ? 'L' : 'M') +
                    ((j * 1000) / steps).toFixed(2) +
                    ' ' +
                    y(line, point[line.key]).toFixed(2),
                )
                .join('')
              return (
                <g key={line.key}>
                  <path
                    d={path + 'L1000 100H0Z'}
                    fill={line.color}
                    opacity={enabled.length === 1 ? 0.1 : 0.045}
                  />
                  <path
                    d={path}
                    stroke={line.color}
                    strokeWidth="1.65"
                    vectorEffect="non-scaling-stroke"
                    fill="none"
                    strokeLinejoin="round"
                  />
                </g>
              )
            })}
          </svg>
          <div className="ticks">
            {[0, 0.25, 0.5, 0.75, 1].map((x) => (
              <span key={x}>{count > 1800 ? timestamp(x).slice(0, 5) : timestamp(x)}</span>
            ))}
          </div>
          {anchor !== undefined && cursor !== undefined && (
            <div
              className="brush"
              style={{
                left: Math.min(anchor, cursor) * 100 + '%',
                width: Math.abs(cursor - anchor) * 100 + '%',
              }}
            />
          )}
          {index !== undefined && (
            <div className="crosshair" style={{ left: (index / steps) * 100 + '%' }}>
              {enabled.map((line) => (
                <i
                  key={line.key}
                  style={{ background: line.color, top: y(line, points[index][line.key]) + '%' }}
                />
              ))}
              <div className={index > steps / 2 ? 'flip' : ''}>
                <time>{timestamp(index / steps)}</time>
                {enabled.map((line) => (
                  <div key={line.key}>
                    <span style={{ color: line.color }}>{line.name}</span> {fixed(points[index][line.key])}{' '}
                    {line.unit}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="legend">
          <div>
            <span>Series</span>
            <span>Current</span>
            <span>Average</span>
            <span>Peak</span>
          </div>
          {lines.map((line) => {
            const s = stats[line.key]
            const active = enabled.includes(line)
            const suffix = lines.length === 2 && lines[0].unit !== lines[1].unit ? line.unit : ''
            return (
              <div key={line.key} className={active ? '' : 'muted'}>
                <button
                  disabled={active && enabled.length === 1}
                  aria-pressed={active}
                  onClick={() => update({ muted: flip(layout.muted, line.key) })}
                >
                  <i style={{ background: line.color }} />
                  {line.name}
                </button>
                <span>
                  {fixed(s.current)}
                  {suffix}
                </span>
                <span>
                  {fixed(s.sum / count)}
                  {suffix}
                </span>
                <span>
                  {fixed(s.peak)}
                  {suffix}
                </span>
              </div>
            )
          })}
        </div>
      </section>
    )
  }
  return (
    <>
      <div className="chart-tools">
        <div className="chart-host">
          <span>{machine.name}</span> · {machine.gpu}
        </div>
        {custom && (
          <button className="admin-button" onClick={() => show()}>
            <ZoomOut size={15} />
            Reset zoom
          </button>
        )}
        <Dropdown
          label="Time range"
          icon={<Clock3 size={15} />}
          value={custom ? timestamp(0) + ' – ' + timestamp(1) : range}
          options={[...Object.keys(ranges), 'Custom range']}
          onChange={(v) => {
            if (v === 'Custom range') dates(tick)
            else {
              setRange(v)
              show()
            }
          }}
        />
        {!custom && (
          <Dropdown
            label="Refresh interval"
            icon={<RefreshCw size={14} />}
            value={refresh}
            options={refreshes}
            onChange={(v) => {
              rate(v)
              sample(tick)
            }}
          />
        )}
        <button
          className="admin-button"
          onClick={() => {
            customize(!edit)
            expand(undefined)
          }}
          aria-expanded={edit}
        >
          <Settings2 size={16} />
          {edit ? 'Done' : 'Panels'}
        </button>
      </div>
      {date !== undefined && (
        <DateRange start={start} window={view} now={date} apply={show} close={() => dates(undefined)} />
      )}
      {edit && (
        <div className="layout-editor admin-box">
          <div>
            <h3>Chart layout</h3>
            <button className="text-link" onClick={() => save(defaults)}>
              <RotateCcw size={14} /> Reset layout
            </button>
          </div>
          {layout.order.map((id, k) => {
            const name = panels[id].name
            const shown = visible.includes(id)
            return (
              <div key={id}>
                <Toggle
                  label={'Show ' + name}
                  checked={shown}
                  disabled={shown && visible.length === 1}
                  onChange={() => update({ hidden: flip(layout.hidden, id) })}
                />
                <span>{name}</span>
                <button
                  title="Full width"
                  aria-label={'Full width ' + name}
                  aria-pressed={layout.wide.includes(id)}
                  onClick={() => update({ wide: flip(layout.wide, id) })}
                >
                  <Columns2 size={16} />
                </button>
                <button
                  aria-label={'Move ' + name + ' up'}
                  disabled={!k}
                  onClick={() => update({ order: move(layout.order, k, k - 1) })}
                >
                  <ArrowUp size={16} />
                </button>
                <button
                  aria-label={'Move ' + name + ' down'}
                  disabled={k === panels.length - 1}
                  onClick={() => update({ order: move(layout.order, k, k + 1) })}
                >
                  <ArrowDown size={16} />
                </button>
              </div>
            )
          })}
        </div>
      )}
      <div className="monitors">{full === undefined ? visible.map(chart) : chart(full)}</div>
    </>
  )
}

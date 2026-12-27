import { useState, useRef, useMemo, useEffect, type PointerEvent } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  Clock3,
  Columns2,
  Expand,
  Minimize2,
  RefreshCw,
  RotateCcw,
  Settings2,
  ZoomOut,
} from 'lucide-react'
import { sampleWindow, seriesPaths, type Metrics, type Sample, type Window } from './metrics'
import { Skeleton } from './skeleton'
import { Dropdown } from './dropdown'
import { Dialog } from './dialog'
import { move, useSetting } from './settings'
import { Toggle } from './toggle'
import './performance.css'

const displayTime = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString([], { hour12: false })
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
      { key: 'incoming', name: 'Total in', color: blue, unit: 'Mbps' },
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
    lines: [{ key: 'read', name: 'Read', color: accent, unit: 'MB/s' }],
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
type Props = {
  machine: { id: string; name: string; memory?: number; hasGpu: boolean }
  samples: Sample[]
  disconnected: boolean
}
function flip<T>(items: T[], value: T) {
  return items.includes(value) ? items.filter((v) => v !== value) : [...items, value]
}
function fixed(value: number) {
  return value.toFixed(1)
}
function localDate(ms: number) {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}

function Reading({ value, suffix }: { value?: number | null; suffix: string }) {
  if (value === undefined)
    return (
      <span aria-busy="true">
        <Skeleton width="3.2em" />
      </span>
    )
  return <span className="reveal">{value === null ? '—' : fixed(value) + suffix}</span>
}

function DateRange({
  earliest,
  window,
  now,
  apply,
  close,
}: {
  earliest: number
  window: Window
  now: number
  apply: (v: Window) => void
  close: () => void
}) {
  const [from, setFrom] = useState(localDate(Math.max(earliest, window.first) * 1000))
  const [to, setTo] = useState(localDate(window.last * 1000))
  const first = Date.parse(from) / 1000
  const last = Date.parse(to) / 1000
  const valid = first >= earliest && last <= now && last - first >= 4
  return (
    <Dialog title="Custom time range" close={close}>
      <label>
        From
        <input type="datetime-local" step="1" value={from} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label>
        To
        <input type="datetime-local" step="1" value={to} onChange={(e) => setTo(e.target.value)} />
      </label>
      <small role={valid ? undefined : 'alert'}>
        Choose at least four seconds within the last 24 hours. Times are local.
      </small>
      <div className="dialog-actions">
        <button className="button glass" onClick={close}>
          Cancel
        </button>
        <button className="button primary" disabled={!valid} onClick={() => apply({ first, last })}>
          <Check size={17} />
          Apply
        </button>
      </div>
    </Dialog>
  )
}

export function Performance({ machine, samples, disconnected }: Props) {
  const [opened] = useState(() => Math.floor(Date.now() / 1000))
  const tick = samples.at(-1)?.time ?? opened
  const [layout, save] = useSetting('charts.' + machine.name, defaults)
  const [range, setRange] = useSetting('chartRange', '5 min')
  const [refresh, rate] = useState(refreshes[0])
  const [edit, customize] = useState(false)
  const [full, expand] = useState<number>()
  const [date, dates] = useState<number>()
  const [custom, zoom] = useState<Window>()
  const [cursor, inspect] = useState<number>()
  const [anchor, drag] = useState<number>()
  const [extent, dragEnd] = useState(0)
  const [held, hold] = useState<number>()
  const [snapshot, sample] = useState(tick)
  const latest = useRef(tick)
  latest.current = tick
  useEffect(() => {
    if (refresh === 'Paused' || refresh === '2s' || custom) return
    const id = setInterval(() => sample(latest.current), parseInt(refresh) * 1000)
    return () => clearInterval(id)
  }, [refresh, custom])
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        expand(undefined)
        customize(false)
        drag(undefined)
        inspect(undefined)
        hold(undefined)
      }
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [])
  const last = held ?? (refresh === '2s' ? tick : snapshot)
  const view = useMemo(() => custom ?? { first: last - ranges[range], last }, [custom, range, last])
  const { points, stats, current } = useMemo(
    () => sampleWindow(view, samples, machine.id),
    [view, samples, machine.id],
  )
  const visible = layout.order.filter((i) => !layout.hidden.includes(i) && (i !== 2 || machine.hasGpu))
  const span = view.last - view.first
  const x = (time: number) => (time - view.first) / span
  const timeAt = (fraction: number) => Math.round(view.first + fraction * span)
  const timestamp = (fraction: number) => displayTime(timeAt(fraction))
  const hovered = cursor === undefined ? undefined : points[cursor]
  const waiting = !disconnected && !custom && refresh !== 'Paused'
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
  function inspectAt(fraction: number) {
    if (!points.length || fraction < x(points[0].time) - 0.02) {
      inspect(undefined)
      return
    }
    const time = timeAt(fraction)
    inspect(
      points.reduce(
        (best, point, n) => (Math.abs(point.time - time) < Math.abs(points[best].time - time) ? n : best),
        0,
      ),
    )
  }
  function chart(i: number) {
    const { name, lines } = panels[i]
    const enabled = lines.filter((line) => !layout.muted.includes(line.key))
    const units = [...new Set(enabled.map((l) => l.unit))]
    const max = (unit: string) => {
      if (unit === '%') return 100
      if (unit === 'GB') return machine.memory
      const peaks = enabled
        .filter((l) => l.unit === unit)
        .map((l) => stats[l.key]?.peak)
        .filter((v) => v !== undefined)
      if (!peaks.length) return undefined
      const peak = Math.max(...peaks)
      const step = unit === '×' ? 2 : peak > 50 ? 20 : peak > 10 ? 8 : 4
      return Math.max(1, Math.ceil((peak * 1.04) / step)) * step
    }
    const scales = units.map(max)
    const y = (line: Series, v: number) => 100 - (100 * v) / (scales[units.indexOf(line.unit)] || 1)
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
            {i === 3 && machine.memory
              ? machine.memory + ' GB total'
              : i === 5
                ? 'Active streams'
                : units.join(' / ')}
          </span>
          <button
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
          tabIndex={points.length ? 0 : -1}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              if (!points.length) return
              e.preventDefault()
              hold(last)
              const next = (cursor ?? points.length) + (e.key === 'ArrowLeft' ? -1 : 1)
              inspect(Math.max(0, Math.min(points.length - 1, next)))
            }
            if (e.key === 'Escape') leave()
          }}
          onBlur={leave}
          onPointerDown={(e) => {
            if (e.button !== 0 || !points.length) return
            e.currentTarget.setPointerCapture(e.pointerId)
            hold(last)
            drag(position(e))
            dragEnd(position(e))
            inspectAt(position(e))
          }}
          onPointerMove={(e) => {
            const fraction = position(e)
            if (anchor !== undefined) dragEnd(fraction)
            inspectAt(fraction)
          }}
          onPointerLeave={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) leave()
          }}
          onPointerCancel={leave}
          onPointerUp={(e) => {
            const end = position(e)
            if (anchor !== undefined && points.length && Math.abs(end - anchor) > 0.025) {
              const first = Math.max(points[0].time, timeAt(Math.min(anchor, end)))
              const last = timeAt(Math.max(anchor, end))
              if (last - first >= 4) show({ first, last })
            }
            leave()
          }}
        >
          {[0, 1, 2, 3, 4].map((v) => (
            <div key={v} className="gridline" style={{ bottom: v * 25 + '%' }}>
              {scales.map((s, k) => (
                <span key={k} style={{ color: units.length > 1 ? enabled[k].color : undefined }}>
                  {s === undefined ? (v === 0 ? 0 : '') : +((v * s) / 4).toFixed(1)}
                </span>
              ))}
            </div>
          ))}
          <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
            {enabled.map((line) =>
              seriesPaths(points, line.key, x, (value) => y(line, value)).map(({ left, right, path }) => (
                <g key={line.key + left}>
                  <path
                    d={path + 'L' + right + ' 100H' + left + 'Z'}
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
              )),
            )}
          </svg>
          {enabled.map((line) => {
            const value = current?.[line.key]
            if (value == null) return null
            return (
              <i
                key={line.key}
                className="latest-point reveal"
                style={{
                  background: line.color,
                  left: x(points.at(-1)!.time) * 100 + '%',
                  top: y(line, value) + '%',
                }}
              />
            )
          })}
          <div className="ticks">
            {[0, 0.25, 0.5, 0.75, 1].map((fraction) => (
              <span key={fraction}>
                {span >= 3600 ? timestamp(fraction).slice(0, 5) : timestamp(fraction)}
              </span>
            ))}
          </div>
          {anchor !== undefined && (
            <div
              className="brush"
              style={{
                left: Math.min(anchor, extent) * 100 + '%',
                width: Math.abs(extent - anchor) * 100 + '%',
              }}
            />
          )}
          {hovered && (
            <div className="crosshair" style={{ left: x(hovered.time) * 100 + '%' }}>
              {enabled.map((line) => {
                const value = hovered.values[line.key]
                return (
                  value != null && (
                    <i key={line.key} style={{ background: line.color, top: y(line, value) + '%' }} />
                  )
                )
              })}
              <div className={x(hovered.time) > 0.5 ? 'flip' : ''}>
                <time>{displayTime(hovered.time)}</time>
                {enabled.map((line) => {
                  const value = hovered.values[line.key]
                  return (
                    <div key={line.key}>
                      <span style={{ color: line.color }}>{line.name}</span>{' '}
                      {value == null ? '—' : fixed(value) + ' ' + line.unit}
                    </div>
                  )
                })}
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
            const value = current?.[line.key]
            const missing = waiting && value !== null ? undefined : null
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
                <Reading value={value ?? missing} suffix={suffix} />
                <Reading value={s ? s.sum / s.count : missing} suffix={suffix} />
                <Reading value={s?.peak ?? missing} suffix={suffix} />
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
          <span>{machine.name}</span> · {machine.id ? 'Worker' : 'Host'}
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
        <DateRange
          earliest={samples[0]?.time ?? opened}
          window={view}
          now={date}
          apply={show}
          close={() => dates(undefined)}
        />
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

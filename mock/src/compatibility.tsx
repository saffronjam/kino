import { canEncode } from './settings'
import { Toggle } from './toggle'
import { useState, useEffect } from 'react'
import { Check, Minus, RefreshCw, SquareCheck, SquareMinus } from 'lucide-react'
import { displayTime, type Machine } from './samples'

const codecs = [
  { id: 'h264', name: 'H.264 / AVC', profile: 'High · 8-bit', decode: true },
  { id: 'hevc', name: 'HEVC', profile: 'Main · 8-bit', decode: true },
  { id: 'hevc10', name: 'HEVC', profile: 'Main 10 · 10-bit', decode: true },
  { id: 'vp9', name: 'VP9', profile: 'Profile 0 · 8-bit', decode: true },
  { id: 'av1', name: 'AV1', profile: 'Main · 10-bit', decode: true },
  { id: 'mpeg2', name: 'MPEG-2', profile: 'Main · 8-bit', decode: true },
]
function Capability({ available }: { available: boolean }) {
  return available ? (
    <span className="positive">
      <Check size={16} />
      Supported
    </span>
  ) : (
    <span className="subtle">
      <Minus size={16} />
      Unavailable
    </span>
  )
}

export function Compatibility({
  machine,
  disabled,
  toggle,
}: {
  machine: Machine
  disabled: string[]
  toggle: (key: string) => void
}) {
  const [checking, run] = useState(false)
  const [checked, stamp] = useState(Date.now)
  useEffect(() => {
    if (!checking) return
    const id = setTimeout(() => {
      stamp(Date.now())
      run(false)
    }, 900)
    return () => clearTimeout(id)
  }, [checking])
  const [hardware, select] = useState(machine.hardware[0])
  const intel = machine.hardware.includes('QSV')
  const nvidia = machine.hardware.includes('NVENC')
  const checks = [
    ['FFmpeg', 'Executable and codec tools', true],
    ['Device access', machine.device, true],
    ['Graphics driver', machine.driver, true],
    ['Intel Quick Sync', intel ? 'QSV available' : 'No Intel device', intel],
    ['NVIDIA NVENC', nvidia ? 'NVENC available' : 'No NVIDIA device', nvidia],
    ['HDR tone mapping', 'HDR10 to SDR', true],
  ] as const
  return (
    <>
      <div className="admin-section-heading">
        <h2>Machine checks</h2>
        <button className="admin-button" disabled={checking} onClick={() => run(true)}>
          <RefreshCw size={15} className={checking ? 'spin' : ''} />
          {checking ? 'Checking…' : 'Run checks'}
        </button>
      </div>
      <div className="admin-box">
        <div className="check-header">
          <strong>{machine.gpu}</strong>
          <span aria-live="polite">
            {checking ? 'Running simulation…' : 'Last simulated check at ' + displayTime(checked)}
          </span>
        </div>
        <ul className="machine-checks" aria-busy={checking}>
          {checks.map(([name, detail, ok]) => (
            <li key={name}>
              {ok ? (
                <SquareCheck size={19} aria-label="Passed" className="positive" />
              ) : (
                <SquareMinus size={19} aria-label="Unavailable" className="subtle" />
              )}
              <div>
                {name}
                <small>{detail}</small>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <div className="admin-section-heading codec-heading">
        <h2>Codec support</h2>
        {machine.hardware.length > 1 && (
          <div className="switcher">
            {machine.hardware.map((name) => (
              <button key={name} onClick={() => select(name)} aria-pressed={name === hardware}>
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="section-note">
        These permissions apply when {hardware} is enabled in{' '}
        <a className="accent" href="#admin/settings">
          Settings
        </a>
        . Existing streams keep their settings.
      </p>
      <div className="admin-box">
        <table className="admin-table codec-table">
          <thead>
            <tr>
              <th>Codec</th>
              <th>Decode</th>
              <th>Encode</th>
              <th>Use hardware</th>
            </tr>
          </thead>
          <tbody>
            {codecs.map((c) => {
              const key = [machine.name, hardware, c.id].join(':')
              return (
                <tr key={key}>
                  <td>
                    <strong>{c.name}</strong>
                    <small>{c.profile}</small>
                  </td>
                  <td>
                    <Capability available={c.decode} />
                  </td>
                  <td>
                    <Capability available={canEncode(hardware, c.id)} />
                  </td>
                  <td>
                    <Toggle
                      checked={!disabled.includes(key)}
                      onChange={() => toggle(key)}
                      label={'Use hardware for ' + c.name + ' ' + c.profile}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}

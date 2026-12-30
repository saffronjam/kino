import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Smartphone } from 'lucide-react'
import { RetryButton } from './retry'
import { Brand } from '../src/brand'
import { message } from '../src/api'
import type { TVClient, Pairing } from './client'
import type { Platform } from './platforms/platform'

export function PairScreen({
  client,
  platform,
  paired,
}: {
  client: TVClient
  platform: Platform
  paired: () => void
}) {
  const [pair, show] = useState<Pairing>()
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  const [left, time] = useState(0)
  useEffect(
    () =>
      platform.subscribe((key) => {
        if (key === 'back') platform.leave()
        if (key === 'select') document.querySelector<HTMLButtonElement>('.tv-retry')?.click()
      }),
    [platform],
  )
  useEffect(() => {
    let active = true,
      timer = 0,
      clock = 0
    fail('')
    show(undefined)
    async function start() {
      const next = await client.start()
      if (!active) return
      show(next)
      const end = Date.now() + next.expires * 1000
      time(next.expires)
      clock = window.setInterval(() => {
        const seconds = Math.ceil((end - Date.now()) / 1000)
        time(Math.max(0, seconds))
        if (seconds <= 0) {
          clearInterval(clock)
          clearTimeout(timer)
          fail('This code has expired.')
        }
      }, 500)
      async function poll() {
        const result = await client.poll(next.device)
        if (!active) return
        if (result === 'approved') paired()
        else if (result === 'expired') fail('This code has expired.')
        else timer = window.setTimeout(() => poll().catch(onError), result * 1000)
      }
      timer = window.setTimeout(() => poll().catch(onError), next.interval * 1000)
    }
    function onError(e: unknown) {
      if (active) {
        clearInterval(clock)
        fail(message(e))
      }
    }
    start().catch(onError)
    return () => {
      active = false
      clearInterval(clock)
      clearTimeout(timer)
    }
  }, [client, paired, attempt])
  const code = pair?.code.replace(/(.{4})(.{4})/, '$1-$2')
  return (
    <main className="pair">
      <div>
        <Brand />
        <h1>Connect your TV</h1>
        {pair && !error ? (
          <>
            <p>Scan the QR code with your phone and approve the matching code.</p>
            <strong>{code}</strong>
            <small>
              Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
            </small>
            <p className="hint">
              <Smartphone />
              Or open Account → Connect a TV
              <br />
              on {new URL(client.origin).host}
            </p>
          </>
        ) : (
          <RetryButton busy={!error} error={error} retry={() => retry((n) => n + 1)} />
        )}
      </div>
      {pair && !error && (
        <QRCodeSVG
          value={client.origin + '/#pair/' + code}
          level="M"
          marginSize={4}
          size={440}
          aria-label="Scan to pair"
        />
      )}
    </main>
  )
}

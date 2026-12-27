import { useEffect, useState } from 'react'
import { Brand } from './brand'
import { CopyButton } from './dialog'

const commands = {
  Local: ['just bootstrap', 'Run from the Kino repository.'],
  Docker: ['docker exec kino-server kino-server bootstrap', 'Use the name of your running server container.'],
  Kubernetes: [
    'kubectl -n kino exec deploy/kino-server -- kino-server bootstrap',
    'Use your server’s namespace and deployment name.',
  ],
}
export function Setup({ refresh }: { refresh: () => void }) {
  const [environment, select] = useState<keyof typeof commands>('Local')
  const [command, hint] = commands[environment]
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  return (
    <main className="signin">
      <section className="setup">
        <Brand />
        <h1>Bootstrap required</h1>
        <p>
          Run the command below, then open the private link it prints to create your administrator passkey.
        </p>
        <div className="setup-tabs" role="group" aria-label="Deployment">
          {Object.keys(commands).map((name) => (
            <button
              key={name}
              aria-pressed={name === environment}
              onClick={() => select(name as keyof typeof commands)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="setup-command">
          <code>{command}</code>
          <CopyButton key={command} value={command} label="Copy command" compact />
        </div>
        <small>{hint}</small>
      </section>
    </main>
  )
}

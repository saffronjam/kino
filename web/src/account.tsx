import { useEffect, useState } from 'react'
import { KeyRound, LogOut, Pencil, Save, Trash2 } from 'lucide-react'
import { type Account, api, date, message, passkey } from './api'
import { ActionDialog, Dialog } from './dialog'
import { PairTV } from './pair'
import './account.css'

export function AccountDialog({
  data,
  refresh,
  close,
  pairCode,
}: {
  data: Account
  refresh: () => void
  close: () => void
  pairCode?: string
}) {
  useEffect(refresh, [refresh])
  const [err, fail] = useState('')
  const [edit, show] = useState<{
    action: 'rename' | 'label' | 'remove' | 'device' | 'disconnect'
    id: string
    value: string
  }>()
  async function change(action: string, id?: string) {
    fail('')
    try {
      if (action === 'add') await passkey({ add: true })
      else await api('account', { action, id })
      refresh()
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <Dialog title="Account" close={close} className="account">
      {edit && (
        <ActionDialog
          title={
            edit.action === 'rename'
              ? 'Rename account'
              : edit.action === 'label'
                ? 'Rename passkey'
                : edit.action === 'device'
                  ? 'Rename TV'
                  : edit.action === 'disconnect'
                    ? 'Disconnect TV?'
                    : 'Remove passkey?'
          }
          action={edit.action === 'remove' ? 'Remove' : edit.action === 'disconnect' ? 'Disconnect' : 'Save'}
          icon={edit.action === 'remove' ? Trash2 : edit.action === 'disconnect' ? LogOut : Save}
          field={
            edit.action === 'remove' || edit.action === 'disconnect'
              ? undefined
              : edit.action === 'rename'
                ? { label: 'Username', value: edit.value, min: 2, max: 40 }
                : {
                    label: edit.action === 'device' ? 'TV name' : 'Passkey name',
                    value: edit.value,
                    min: 1,
                    max: 79,
                  }
          }
          close={() => show(undefined)}
          submit={async (name) => {
            await api('account', {
              action: edit.action === 'disconnect' ? 'revoke' : edit.action,
              id: edit.id,
              name,
            })
            refresh()
          }}
        >
          {edit.action === 'disconnect' && (
            <p>Playback on “{edit.value}” will stop. You can pair it again later.</p>
          )}
          {edit.action === 'remove' && <p>You won’t be able to sign in with “{edit.value}” anymore.</p>}
        </ActionDialog>
      )}
      {err && <p role="alert">{err}</p>}
      <section className="line identity">
        <div>
          <small>Username</small>
          <strong>{data.user.name}</strong>
        </div>
        <button
          className="small-btn"
          onClick={() => show({ action: 'rename', id: '', value: data.user.name })}
        >
          <Pencil size={16} /> Rename
        </button>
      </section>
      <section>
        <h3>Passkeys</h3>
        {data.keys.map(([id, label, time]) => (
          <div className="line" key={id}>
            <div>
              {label}
              <small>Added {date(time)}</small>
            </div>
            <div className="account-actions">
              <button className="small-btn" onClick={() => show({ action: 'label', id, value: label })}>
                <Pencil size={16} /> Rename
              </button>
              <button
                className="small-btn"
                disabled={data.keys.length < 2}
                onClick={() => show({ action: 'remove', id, value: label })}
              >
                <Trash2 size={16} /> Remove
              </button>
            </div>
          </div>
        ))}
        <div className="account-actions">
          <button className="small-btn" onClick={() => change('add')}>
            <KeyRound size={16} /> Add passkey
          </button>
        </div>
      </section>
      <section>
        <h3>Connected TVs</h3>
        {data.devices?.map(([id, label, expiry]) => (
          <div className="line" key={id}>
            <div>
              {label}
              <small>Expires {date(expiry)}</small>
            </div>
            <div className="account-actions">
              <button className="small-btn" onClick={() => show({ action: 'device', id, value: label })}>
                <Pencil size={16} /> Rename
              </button>
              <button className="small-btn" onClick={() => show({ action: 'disconnect', id, value: label })}>
                <LogOut size={16} /> Disconnect
              </button>
            </div>
          </div>
        ))}
        <PairTV name={data.user.name} initial={pairCode} refresh={refresh} />
      </section>
      <section>
        <h3>Signed-in devices</h3>
        {data.sessions.map(([id, label, expiry]) => (
          <div className="line" key={id}>
            <div>
              {id === data.current ? 'This device' : 'Browser'}
              <small>{label}</small>
              <small>Expires {date(expiry)}</small>
            </div>
            <button className="small-btn" onClick={() => change('revoke', id)}>
              <LogOut size={16} /> Sign out
            </button>
          </div>
        ))}
      </section>
    </Dialog>
  )
}

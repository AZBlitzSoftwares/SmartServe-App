import { useEffect, useState } from 'react'
import { isLaptopOrigin } from '../../lib/serverSwitch'

/* On the event laptop only: is everything in the cloud yet? Shows what the
   laptop has not sent, the last upload, and - after "Upload to cloud now" -
   the check of the cloud against the laptop (orders received, accepted,
   delivered, cancelled, dishes, KOTs: laptop vs cloud). The laptop also
   uploads by itself every few seconds whenever it has internet, and once
   more when its server window is closed. */

const box = { background: '#fff', borderRadius: 12, padding: '12px 14px', marginBottom: 12, boxShadow: 'var(--shadow)', borderLeft: '4px solid #0F766E' }
const small = { fontSize: 12.5, color: 'var(--ink2)', lineHeight: 1.5 }
const ROWS = [['orders', 'Orders received'], ['accepted', 'Accepted'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled'], ['open', 'Still open'],
  ['lines', 'Dish lines'], ['plates', 'Plates ordered'], ['cancelledPlates', 'Plates cancelled'], ['kots', 'KOTs']]
const clock = t => (t ? new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }) : '')

function lastTry(u) {
  if (!u) return 'No upload yet.'
  if (u.error) return u.offline ? 'No internet - it tries again by itself.' : `Stopped: ${u.error}`
  const parts = []
  if (u.total) parts.push(`${u.total} rows sent`)
  if (u.failedCount) parts.push(`${u.failedCount} rows refused by the cloud`)
  if (!parts.length) parts.push('cloud already up to date')
  return parts.join(', ')
}

function Panel() {
  const [h, setH] = useState(null)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    let alive = true
    const read = () => fetch('/__ss/health', { cache: 'no-store' }).then(r => r.json()).then(j => { if (alive) setH(j) }).catch(() => {})
    read()
    const id = setInterval(read, 5000)
    return () => { alive = false; clearInterval(id) }
  }, [])
  if (!h) return null
  const pend = h.status?.pending
  const u = h.upload
  const names = Object.fromEntries((h.events || []).map(e => [e.id, e.name]))
  async function uploadNow() {
    setMsg('Uploading...')
    try {
      const r = await fetch('/__ss/upload', { method: 'POST' }).then(x => x.json())
      setMsg(r.started ? 'Uploading now. The check against the cloud appears here in a minute.' : (r.why || 'Not started.'))
    } catch { setMsg('The laptop server did not answer.') }
  }
  return (
    <div style={box} data-testid="cloud-upload">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 900, fontSize: 14.5 }}>
            {h.dev ? 'Test mode: nothing is sent to the cloud'
              : pend ? `☁ ${pend} change(s) not in the cloud yet` : pend === 0 ? '☁ The cloud has everything from this laptop' : '☁ Cloud upload'}
          </div>
          {!h.dev && <div style={small}>{h.uploading ? 'Uploading now…' : `Last try ${clock(u?.at)}: ${lastTry(u)}`}</div>}
        </div>
        {!h.dev && (
          <button onClick={uploadNow} disabled={!!h.uploading} data-testid="upload-now"
            style={{ background: '#0F766E', color: '#fff', border: 'none', borderRadius: 10, padding: '9px 14px', fontSize: 13, fontWeight: 800, opacity: h.uploading ? 0.6 : 1 }}>
            ⬆ Upload to cloud now
          </button>
        )}
      </div>
      {msg && <div style={{ ...small, marginTop: 6, fontWeight: 700 }}>{msg}</div>}
      {u?.verify?.map(v => (
        <div key={v.event} style={{ marginTop: 10 }} data-testid="upload-check">
          <div style={{ fontSize: 12.5, fontWeight: 800 }}>
            Check {clock(u.verifyAt || u.at)} · {names[v.event] || 'Event'}:{' '}
            <span style={{ color: v.exact ? '#15803D' : '#B91C1C' }}>{v.exact ? 'the cloud matches this laptop exactly' : 'the cloud does NOT match yet'}</span>
          </div>
          <table style={{ borderCollapse: 'collapse', fontSize: 12, marginTop: 4 }}>
            <thead><tr><th style={{ textAlign: 'left', padding: '2px 10px 2px 0' }} /><th style={{ textAlign: 'right', padding: '2px 8px' }}>Laptop</th><th style={{ textAlign: 'right', padding: '2px 8px' }}>Cloud</th></tr></thead>
            <tbody>
              {ROWS.map(([k, label]) => (
                <tr key={k} style={{ color: v.local[k] === v.cloud[k] ? 'inherit' : '#B91C1C', fontWeight: v.local[k] === v.cloud[k] ? 400 : 800 }}>
                  <td style={{ padding: '1px 10px 1px 0' }}>{label}</td>
                  <td style={{ textAlign: 'right', padding: '1px 8px' }}>{v.local[k]}</td>
                  <td style={{ textAlign: 'right', padding: '1px 8px' }}>{v.cloud[k]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {v.cloudOnly?.orders > 0 && <div style={small}>The cloud also has {v.cloudOnly.orders} order(s) placed on the cloud itself.</div>}
        </div>
      ))}
    </div>
  )
}

export default function CloudUploadPanel() {
  return isLaptopOrigin() ? <Panel /> : null
}

/* Smart Serve Maestro - the view-only screens (their own users, signed in at /supervisor,
   or at /host, which takes only these):
     Control Desk screen  (role screen_desk)      the Control Desk, every action removed
     Kitchens screen      (role screen_kitchens)  every kitchen side by side
     Host screen          (role screen_host)      which tables and covers are vacant (tablet or phone)
   and one that can do one thing:
     Delivery screen      (role screen_deliver)   every kitchen's KOTs, with search and Delivered
   Anyone around a view-only screen may look; nobody can change anything from it. Signing out
   needs the screen's own PIN, and the screen is kept awake while it is shown. */
import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { serviceDates } from '../components/guest/deviceEntry'
import ControlDesk from './ControlDesk'
import KitchensScreen from './KitchensScreen'
import HostScreen from './HostScreen'
import DeliveryScreen from './DeliveryScreen'
import './maestro.css'

export const SCREEN_ROLES = ['screen_desk', 'screen_kitchens', 'screen_host', 'screen_deliver']
export const SCREEN_LABEL = { screen_desk: 'Control Desk screen', screen_kitchens: 'Kitchens screen', screen_host: 'Host screen', screen_deliver: 'Delivery screen' }

export default function BigScreen({ user, event, onSignOut, backRef }) {
  const [ask, setAsk] = useState(false)
  const [pin, setPin] = useState('')
  const [err, setErr] = useState('')

  // Android's Back closes the sign-out question, nothing else. Back, full screen and keeping the
  // screen on: useAppScreen in SupervisorApp.jsx (src/lib/appScreen.js)
  useEffect(() => { if (!backRef) return undefined; backRef.current = () => setAsk(false); return () => { backRef.current = null } }, [backRef])

  // Signs itself out (back to the sign-in page) when its login is switched off or its event is no
  // longer tonight: the switch from the dry run to the event then moves every screen by itself
  const outRef = useRef(onSignOut)
  useEffect(() => { outRef.current = onSignOut })
  useEffect(() => {
    if (!user?.id || user.id === 'demo') return
    let alive = true
    const check = async () => {
      try {
        const [s, e] = await Promise.all([
          supabase.from('supervisors').select('id,is_active').eq('id', user.id).maybeSingle(),
          event?.id ? supabase.from('events').select('id,date').eq('id', event.id).maybeSingle() : Promise.resolve({ data: null }),
        ])
        if (!alive || s.error || e.error) return
        const loginOff = s.data && s.data.is_active === false
        const notTonight = e.data && e.data.date && !serviceDates().includes(String(e.data.date).slice(0, 10))
        if (loginOff || notTonight) outRef.current()
      } catch { /* offline: try again later */ }
    }
    check()
    const t = setInterval(check, 20000)
    return () => { alive = false; clearInterval(t) }
  }, [user?.id, event?.id])

  if (!event) {
    return (
      <div className="ms" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)' }}>
        <div className="card" style={{ maxWidth: 420, textAlign: 'center' }}>
          <h3>{SCREEN_LABEL[user?.role] || 'Screen'}</h3>
          <p className="sub">The event for this screen could not be found. Ask the admin to check this screen's sign-in.</p>
          <button className="btn btn-navy" onClick={onSignOut}>Sign out</button>
        </div>
      </div>
    )
  }

  function tryExit() {
    if (String(pin).trim() && String(pin).trim() === String(user?.pin || '').trim()) { setAsk(false); onSignOut() }
    else { setErr('Wrong PIN'); setPin('') }
  }

  return (
    <>
      {user.role === 'screen_kitchens'
        ? <KitchensScreen eventData={event} />
        : user.role === 'screen_host'
        ? <HostScreen eventData={event} />
        : user.role === 'screen_deliver'
        ? <DeliveryScreen eventData={event} user={user} />
        : <div className="ss-screen"><ControlDesk eventData={event} readOnly /></div>}
      <button className="ss-exit" title="Sign out (needs this screen's PIN)" onClick={() => { setAsk(true); setPin(''); setErr('') }}>⏻ Sign out</button>
      {ask && (
        <div className="ms">
          <div className="sheet-bg" onClick={() => setAsk(false)}>
            <div className="sheet" onClick={e => e.stopPropagation()}>
              <h3>Sign out this screen?</h3>
              <p>Enter the PIN of {SCREEN_LABEL[user.role]} “{user.name}”.</p>
              <input className="fld" type="password" inputMode="numeric" autoFocus value={pin} onChange={e => { setPin(e.target.value); setErr('') }}
                onKeyDown={e => { if (e.key === 'Enter') tryExit() }} style={{ width: '100%', height: 42, fontSize: 18, marginBottom: 10 }} />
              {err && <p style={{ color: 'var(--red)', fontWeight: 700 }}>{err}</p>}
              <div className="row">
                <button className="btn btn-navy" onClick={tryExit}>Sign out</button>
                <button className="btn btn-ghost" onClick={() => setAsk(false)}>Cancel</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

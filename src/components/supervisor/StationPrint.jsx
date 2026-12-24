import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { getDeviceId } from '../../lib/deviceId'
import { serviceDates } from '../guest/deviceEntry'
import { printKotWindow, kotAsOrder } from '../../lib/kotSlip'
import { watchChanges, onLaptop } from '../../lib/liveRev'
import { stationsOn, stationName, stationDesks, takeStation, releaseStation, onDesksChanged, isNet, onServerLaptop, netPrintOffByHand, virtualOn } from '../../lib/stations'
import { onStationChange, setStation, stationEventId, stationStatus } from '../../lib/printStation'
import { eposProbe } from '../../lib/eposPrint'

/* Operating stations: the laptop of a station prints that station's KOTs on its own USB
   printer (the printer the desk's Chrome prints on), on any tab, as long as someone is
   signed in. It asks the server for the slips waiting for its station; the server hands
   each one out once (ss_station_claim), so nothing prints twice.

   Which laptop: set on that laptop, Live Orders > Station 2 > "Print here". */

const PRINT_GAP_MS = 250

/* The event laptop's own desk prints the network printers of all stations by itself (nothing to
   switch on at the venue): when nobody prints them yet, it was not switched off here by hand, and
   an Epson printer answers. Other makes stay with the Print Hub.
   A laptop prints for one event at a time: the event open on this desk (a Dry Run of the same day
   must not keep it). Only what was switched on by hand stays where it is. */
let netLook = 0
let lookedFor = null
const AUTO = 'ss_net_print_auto'
const autoFor = () => { try { return localStorage.getItem(AUTO) } catch { return null } }
async function netPrintingByItself(events, openId) {
  if (!onServerLaptop() || !openId) return
  const now = stationEventId()
  if (now === openId || (now && autoFor() !== now)) return
  if (lookedFor === openId && Date.now() - netLook < 10000) return
  netLook = Date.now(); lookedFor = openId
  for (const ev of events.filter(e => e.id === openId && !virtualOn(e.stations) && !netPrintOffByHand(e.id))) {
    const { data } = await supabase.from('kitchens').select('printer_ip,printer_port,station_no,is_active').eq('event_id', ev.id)
    const ips = (data || []).filter(p => p.is_active !== false && p.station_no != null && isNet(p) && [null, 80, 9100].includes(p.printer_port)).map(p => String(p.printer_ip).trim())
    if (!ips.length) continue
    const st = await stationStatus(ev.id)
    if (st.error || (st.station && st.active)) continue
    const there = await Promise.all(ips.slice(0, 8).map(ip => eposProbe(ip, 4000)))
    if (there.some(Boolean) && stationEventId() === now) {
      try { localStorage.setItem(AUTO, ev.id) } catch { /* private mode */ }
      setStation(ev.id, true)
      return
    }
  }
}
const autoPrintOn = () => { try { return localStorage.getItem('ss_autoprint') !== 'off' } catch { return true } }

export function StationPrintRunner({ openId }) {
  const open = useRef(openId)
  useEffect(() => { open.current = openId }, [openId])
  const [mine, setMine] = useState([])          // [{ ev, stations: [no] }]
  const [blocked, setBlocked] = useState(false)
  const [net, setNet] = useState(() => !!stationEventId())   // the network printing notice sits in the same corner
  useEffect(() => onStationChange(() => setNet(!!stationEventId())), [])
  const st = useRef({ mine: [], at: 0, busy: false, again: false, blocked: false, none: false })

  useEffect(() => {
    const s = st.current
    let stopped = false
    const wait = ms => new Promise(r => setTimeout(r, ms))

    async function whichStations() {
      const { data, error } = await supabase.from('events').select('id,name,stations').not('stations', 'is', null).in('date', serviceDates())
      if (error) { if (/stations/.test(String(error.message || ''))) s.none = true; return }   // no database update yet
      netPrintingByItself((data || []).filter(e => stationsOn(e.stations)), open.current).catch(() => {})
      const out = []
      for (const ev of (data || []).filter(e => stationsOn(e.stations))) {
        const desks = await stationDesks(ev.id)
        if (!desks) return
        const nos = desks.filter(d => d.device === getDeviceId() && ev.stations.list.some(x => x.no === d.station)).map(d => d.station)
        if (nos.length) out.push({ ev, stations: nos })
      }
      s.mine = out; s.at = Date.now()
      if (!stopped) setMine(cur => (JSON.stringify(cur) === JSON.stringify(out) ? cur : out))
    }

    async function printFor({ ev }) {
      for (;;) {
        if (stopped || s.blocked || !autoPrintOn()) return
        const { data, error } = await supabase.rpc('ss_station_claim', { p_event: ev.id, p_device: getDeviceId(), p_limit: 5 })
        if (error || !data?.length) return
        for (let i = 0; i < data.length; i++) {
          const k = data[i]
          let ok
          try { ok = printKotWindow(kotAsOrder(k), false, ev.name, { quiet: true }) !== false } catch { ok = true }
          if (!ok) {
            // the browser blocked the window: these slips wait again until someone allows pop-ups
            s.blocked = true; setBlocked(true)
            await supabase.rpc('ss_station_unclaim', { p_event: ev.id, p_device: getDeviceId(), p_ids: data.slice(i).map(x => x.id) })
            return
          }
          await wait(PRINT_GAP_MS)
        }
      }
    }

    async function tick() {
      if (stopped || s.none) return
      if (s.busy) { s.again = true; return }
      s.busy = true
      try {
        if (Date.now() - s.at > 5000) await whichStations()
        for (const m of s.mine) await printFor(m)
      } catch { /* the next tick tries again */ }
      s.busy = false
      if (s.again && !stopped) { s.again = false; tick() }
    }
    tick()
    const every = () => (s.mine.length ? 300 : 2000)
    const cloud = () => (s.mine.length ? 1500 : 5000)
    const stop = watchChanges(() => tick(), { cloudMs: cloud, hiddenCloudMs: cloud, everyMs: every, hiddenEveryMs: every, safetyMs: onLaptop ? 6000 : 15000 })
    const again = () => { s.at = 0; s.blocked = false; setBlocked(false); tick() }
    const off = onDesksChanged(again)
    s.retry = again
    return () => { stopped = true; stop(); off() }
  }, [])

  if (!mine.length) return null
  const off = !autoPrintOn()
  const bad = blocked || off
  return (
    <div data-testid="station-runner" style={{ position:'fixed', left:12, bottom: net ? 72 : 12, zIndex:91, maxWidth:'calc(100vw - 180px)',
      background: bad ? '#FEE2E2' : '#ECFDF5', border:'1.5px solid ' + (bad ? '#FCA5A5' : '#6EE7B7'), color: bad ? '#991B1B' : '#065F46',
      borderRadius:12, padding:'7px 12px', fontSize:12, fontWeight:800, boxShadow:'0 4px 14px rgba(0,0,0,0.12)', lineHeight:1.35 }}>
      🖨 This laptop prints {mine.map(m => m.stations.map(n => stationName(m.ev.stations, n)).join(' + ') + (mine.length > 1 ? ' (' + m.ev.name + ')' : '')).join(' · ')}
      {off && <div style={{ fontWeight:600 }}>Auto-print is OFF here (Live Orders, top right): its KOTs are waiting.</div>}
      {blocked && <div style={{ fontWeight:600 }}>KOTs are not printing: the browser blocked the print window. Allow pop-ups for this site, or open the desk with “6 Open Desk”.
        <button onClick={() => st.current.retry?.()} style={{ marginLeft:8, border:'none', borderRadius:8, background:'#991B1B', color:'#fff', fontWeight:800, fontSize:12, padding:'3px 10px', cursor:'pointer' }}>Try again</button></div>}
    </div>
  )
}

/* "Print here" for one station (Live Orders and Control). Taking it from another laptop
   that is working needs the supervisor or admin PIN. */
export function StationLaptop({ eventId, no, name, desk, small }) {
  const [ask, setAsk] = useState(false)
  const [pin, setPin] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  async function take(p) {
    setBusy(true); setMsg('')
    const r = await takeStation(eventId, no, p || null)
    setBusy(false)
    if (r?.ok) { setAsk(false); setPin(''); return }
    if (r?.reason === 'PIN') { setAsk(true); return }
    setMsg(r?.reason === 'BAD_PIN' ? 'Incorrect PIN.' : 'Not saved: ' + (r?.error || 'try again'))
  }
  async function release() {
    if (!window.confirm('Stop printing ' + name + ' on this laptop?')) return
    setBusy(true); await releaseStation(eventId, no); setBusy(false)
  }
  const btn = (bg, fg, bd) => ({ border:'1.5px solid ' + (bd || bg), background:bg, color:fg, borderRadius:9, padding: small ? '5px 10px' : '6px 12px', fontSize:12.5, fontWeight:800, cursor:'pointer', whiteSpace:'nowrap' })
  return (
    <span data-testid={'laptop-' + no} style={{ display:'inline-flex', alignItems:'center', gap:8, flexWrap:'wrap', fontSize:12.5 }}>
      {desk?.mine ? <>
        <span style={{ color:'#15803D', fontWeight:800 }}>🖨 {name} prints on this laptop ✓</span>
        <button onClick={release} disabled={busy} style={btn('#fff', '#475569', 'var(--line)')}>Stop</button>
      </> : <>
        {desk && <span style={{ color: desk.there ? '#475569' : '#B91C1C', fontWeight:700 }}>🖨 {name} prints on {desk.label || 'another laptop'}{desk.there ? '' : ' (not answering)'}</span>}
        {!ask && <button data-testid={'print-here-' + no} onClick={() => take()} disabled={busy} style={desk?.there ? btn('#fff', 'var(--ink)', 'var(--line)') : btn('var(--ink)', '#fff')}>🖨 Print {name} on this laptop</button>}
      </>}
      {ask && !desk?.mine && <>
        <span style={{ fontWeight:700 }}>Supervisor PIN:</span>
        <input type="password" inputMode="numeric" autoFocus value={pin} onChange={e => setPin(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') take(pin) }}
          style={{ border:'1.5px solid var(--line)', borderRadius:8, padding:'5px 8px', fontSize:13, width:90 }} />
        <button onClick={() => take(pin)} disabled={busy || !pin} style={btn('var(--ink)', '#fff')}>OK</button>
        <button onClick={() => { setAsk(false); setPin(''); setMsg('') }} style={btn('#fff', '#475569', 'var(--line)')}>Cancel</button>
      </>}
      {msg && <span style={{ color:'#B91C1C', fontWeight:700 }}>{msg}</span>}
    </span>
  )
}

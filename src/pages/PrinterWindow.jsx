import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { getDeviceId } from '../lib/deviceId'
import { stationLabel } from '../lib/printStation'
import { serviceDates } from '../components/guest/deviceEntry'
import { printKotHere, kotAsOrder } from '../lib/kotSlip'
import { watchChanges, onLaptop } from '../lib/liveRev'
import { stationsOn, stationName, isUsb, printerWindows } from '../lib/stations'

/* /printer - the small window of a second (third) USB printer on a station's laptop.

   A browser prints on one printer only. "7 Second USB Printer" of the Offline Kit, or
   "SmartServe Station Desk" on the other laptops, opens this page in a browser profile of
   its own that prints on the printer chosen there (?on=<its name on this laptop>). Here
   one taps which KOT printer it is; from then on this window prints that printer's KOTs.
   No sign-in: it only prints. It may stay behind other windows. */

const KEY = 'ss_printer_window'
const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
const ON = (params.get('on') || '').slice(0, 80)
const saved = () => { try { return localStorage.getItem(KEY) || null } catch { return null } }
const save = id => { try { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY) } catch { /* private mode */ } }

export default function PrinterWindow() {
  const [list, setList] = useState(null)      // [{ id, name, station, ev, usb, win }]
  const [picked, setPicked] = useState(saved)
  const [ask, setAsk] = useState(null)        // printer id that needs a PIN
  const [pin, setPin] = useState('')
  const [msg, setMsg] = useState('')
  const [lost, setLost] = useState(false)
  const [last, setLast] = useState(null)      // { no, at, n }
  const [away, setAway] = useState(false)     // the server does not answer
  const count = useRef(0)

  // today's events with operating stations, and their USB printers
  useEffect(() => {
    let stop = false, timer = null
    async function load() {
      const ev = await supabase.from('events').select('id,name,stations').not('stations', 'is', null).in('date', serviceDates())
      if (stop) return
      if (ev.error) setAway(true)
      else {
        const on = (ev.data || []).filter(e => stationsOn(e.stations))
        const out = []
        let bad = false
        for (const e of on) {
          const [k, wins] = await Promise.all([
            supabase.from('kitchens').select('id,name,station_no,printer_ip,cloud_print_id,sort_order,is_active').eq('event_id', e.id),
            printerWindows(e.id),
          ])
          if (k.error) { bad = true; break }
          for (const p of (k.data || []).filter(p => p.is_active !== false && e.stations.list.some(s => s.no === p.station_no))
            .sort((a, b) => a.station_no - b.station_no || (a.sort_order || 0) - (b.sort_order || 0))) {
            out.push({ id: p.id, name: p.name, station: stationName(e.stations, p.station_no), no: p.station_no, ev: e, usb: isUsb(p), win: wins.find(w => w.kitchen === p.id) || null })
          }
        }
        if (stop) return
        setAway(bad)
        if (!bad) setList(cur => (JSON.stringify(cur) === JSON.stringify(out) ? cur : out))
      }
      timer = setTimeout(load, 4000)
    }
    load()
    return () => { stop = true; clearTimeout(timer) }
  }, [])

  const mine = (list || []).find(p => p.id === picked) || null
  const evName = useRef('')
  useEffect(() => { evName.current = mine?.ev.name || '' }, [mine?.ev.name])
  useEffect(() => { document.title = (mine ? mine.name + ' · ' + mine.station : 'Printer window') + ' - Smart Serve' }, [mine])

  // the slips of this printer
  const ready = !!mine
  useEffect(() => {
    if (!picked || !ready) return
    let stopped = false, busy = false, again = false
    async function tick() {
      if (stopped) return
      if (busy) { again = true; return }
      busy = true
      try {
        for (;;) {
          const { data, error } = await supabase.rpc('ss_printer_claim', { p_kitchen: picked, p_device: getDeviceId(), p_limit: 5 })
          if (stopped) break
          if (error) { setAway(true); break }
          setAway(false)
          setLost(!data?.mine)
          const kots = data?.kots || []
          if (!kots.length) break
          for (const k of kots) {
            await printKotHere(kotAsOrder(k), evName.current)
            count.current += 1
            setLast({ no: k.kot_no, at: new Date(), n: count.current })
          }
        }
      } catch { setAway(true) }
      busy = false
      if (again && !stopped) { again = false; tick() }
    }
    tick()
    const stop = watchChanges(() => tick(), { cloudMs: 1500, hiddenCloudMs: 1500, everyMs: 300, hiddenEveryMs: 300, safetyMs: onLaptop ? 5000 : 15000 })
    return () => { stopped = true; stop() }
  }, [picked, ready])

  async function take(id, p) {
    setMsg('')
    const { data, error } = await supabase.rpc('ss_printer_take', { p_kitchen: id, p_device: getDeviceId(), p_label: stationLabel(), p_printer: ON || null, p_pin: p || null })
    if (!error && data?.ok) { setAsk(null); setPin(''); setLost(false); setPicked(id); save(id); return }
    if (data?.reason === 'PIN') { setAsk(id); return }
    setMsg(data?.reason === 'BAD_PIN' ? 'Incorrect PIN.' : 'Not saved: ' + (error?.message || 'this printer is not there any more'))
  }
  async function letGo() {
    if (!window.confirm('Stop printing ' + mine.name + ' in this window?\n\nIts KOTs then print on the laptop’s main printer.')) return
    await supabase.rpc('ss_printer_release', { p_kitchen: picked, p_device: getDeviceId() })
    setPicked(null); save(null); setLast(null); count.current = 0
  }
  const test = () => printKotHere(kotAsOrder({ id: '00000000-test', created_at: new Date().toISOString(), kot_no: 'TEST', table_number: 'TEST',
    category_name: (mine ? mine.station + ' · ' + mine.name : ON || 'Printer'), items: [{ name: 'Printer test', qty: 1 }] }), mine?.ev.name || 'Printer test')

  const btn = (bg, fg, bd) => ({ border:'1.5px solid ' + (bd || bg), background:bg, color:fg, borderRadius:10, padding:'9px 15px', fontSize:14, fontWeight:800, cursor:'pointer' })
  const off = mine && !mine.usb
  const good = mine && !lost && !away && !off
  const choose = !mine || lost
  return (
    <div style={{ minHeight:'100vh', background:'#F6F2F7', fontFamily:'Manrope, sans-serif', color:'#1E1B2E', padding:16, boxSizing:'border-box' }}>
      <div style={{ maxWidth:560, margin:'0 auto' }}>
        <div style={{ fontSize:13, fontWeight:800, color:'#5B5470' }}>Smart Serve · printer window</div>
        <div data-testid="pw-on" style={{ fontSize:14, marginTop:3 }}>{ON ? <>This window prints on <b>{ON}</b></>
          : <span style={{ color:'#92400E', fontWeight:700 }}>Open this window with “7 Second USB Printer” (Offline Kit) or “SmartServe Station Desk”, so that it prints on the right printer without a print dialog.</span>}</div>

        {away && <div role="alert" data-testid="pw-away" style={{ marginTop:12, background:'#FEE2E2', border:'1.5px solid #FCA5A5', color:'#991B1B', borderRadius:12, padding:'10px 14px', fontSize:14, fontWeight:800 }}>
          The server does not answer. Check the Wi-Fi and Station 1’s laptop. This window goes on by itself.</div>}

        {mine && !lost && (
          <div data-testid="pw-card" style={{ marginTop:12, background:'#fff', borderRadius:16, padding:'16px 18px', borderTop:'6px solid ' + (good ? '#16A34A' : '#DC2626'), boxShadow:'0 4px 18px rgba(30,27,46,0.08)' }}>
            <div style={{ fontSize:26, fontWeight:900, lineHeight:1.15 }}>{mine.name}</div>
            <div style={{ fontSize:15, fontWeight:700, color:'#5B5470', marginTop:2 }}>{mine.station} · {mine.ev.name}</div>
            <div data-testid="pw-state" style={{ marginTop:12, fontSize:16, fontWeight:900, color: good ? '#15803D' : '#B91C1C' }}>
              {off ? 'This printer is set to Network now: the Print Hub prints it.' : good ? '✓ Ready. Its KOTs print here by themselves.' : 'Waiting for the server…'}</div>
            <div data-testid="pw-last" style={{ marginTop:4, fontSize:14, color:'#5B5470' }}>{last ? `Last: KOT ${last.no} at ${last.at.toLocaleTimeString('en-IN', { hour:'2-digit', minute:'2-digit', second:'2-digit' })} · ${last.n} printed` : 'Nothing printed yet.'}</div>
            <div style={{ display:'flex', gap:8, marginTop:14, flexWrap:'wrap' }}>
              <button onClick={test} data-testid="pw-test" style={btn('#1E1B2E', '#fff')}>🖨 Test print</button>
              <button onClick={letGo} style={btn('#fff', '#5B5470', '#D9D2E0')}>Stop / change printer</button>
            </div>
            <div style={{ marginTop:14, fontSize:13, color:'#5B5470', lineHeight:1.5 }}>Keep this window open. Other windows may lie on top of it. If it is closed, its KOTs come out on the laptop’s main printer.</div>
          </div>
        )}

        {choose && (
          <div style={{ marginTop:12, background:'#fff', borderRadius:16, padding:'14px 16px', boxShadow:'0 4px 18px rgba(30,27,46,0.08)' }}>
            {lost && <div style={{ color:'#B91C1C', fontWeight:800, fontSize:14, marginBottom:8 }}>Another window prints this printer now. To print it here again, tap it.</div>}
            <div style={{ fontSize:16, fontWeight:900 }}>Which KOT printer is this?</div>
            <div style={{ fontSize:13, color:'#5B5470', margin:'3px 0 10px' }}>Tap its name. If unsure, tap Test print and see which printer moves.</div>
            {(list || []).filter(p => p.usb).map(p => {
              const other = p.win?.open && p.win.device !== getDeviceId()
              return (
                <div key={p.id} style={{ marginBottom:8 }}>
                  <button data-testid={'pw-pick-' + p.name} onClick={() => take(p.id)} style={{ ...btn('#fff', '#1E1B2E', '#D9D2E0'), width:'100%', textAlign:'left' }}>
                    <span style={{ fontSize:16 }}>{p.name}</span> <span style={{ fontWeight:600, color:'#5B5470' }}>· {p.station} · {p.ev.name}</span>
                    {other && <span style={{ display:'block', fontSize:12, color:'#92400E' }}>prints in another window now ({p.win.label || 'another laptop'})</span>}
                  </button>
                  {ask === p.id && <div style={{ display:'flex', gap:6, alignItems:'center', marginTop:6, fontSize:13, fontWeight:700 }}>
                    Supervisor PIN: <input type="password" inputMode="numeric" autoFocus value={pin} onChange={e => setPin(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') take(p.id, pin) }}
                      style={{ border:'1.5px solid #D9D2E0', borderRadius:8, padding:'6px 8px', width:90, fontSize:14 }} />
                    <button onClick={() => take(p.id, pin)} disabled={!pin} style={btn('#1E1B2E', '#fff')}>OK</button></div>}
                </div>
              )
            })}
            {list && !list.some(p => p.usb) && <div data-testid="pw-none" style={{ fontSize:14, color:'#92400E', fontWeight:700, lineHeight:1.5 }}>
              No event today has a USB printer at an operating station. On the desk: Control › KOT printing › Operating stations › Add printer. This list then fills by itself.</div>}
            {!list && !away && <div style={{ fontSize:14, color:'#5B5470' }}>Loading…</div>}
            <button onClick={test} style={{ ...btn('#fff', '#1E1B2E', '#D9D2E0'), marginTop:4 }}>🖨 Test print</button>
            {msg && <div style={{ color:'#B91C1C', fontWeight:700, fontSize:13, marginTop:8 }}>{msg}</div>}
          </div>
        )}
      </div>
    </div>
  )
}

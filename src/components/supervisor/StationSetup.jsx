import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { printKotWindow, kotAsOrder } from '../../lib/kotSlip'
import { StationLaptop } from './StationPrint'
import NetPrinters from './NetPrinters'
import { StationLogins } from './StationHome'
import { stationName, isUsb, prints, setCourse, setCat, menuUnits, printsFromOldSetup, tellStations, useStationDesks, usePrinterWindows, windowsMissing,
  shareOut, virtualOn, virtualUrl, setVirtual, makeStationLogins, dropStationLogins, switchedOff, printerBack, MAX_STATIONS, MAX_PRINTERS } from '../../lib/stations'

/* Control > KOT printing > Operating stations (guest and captain events).

   1 to 4 stations, each with its own KOT printers; a table of ticks says which course or
   category prints where. The same item ticked twice is shared one by one. Auto-print is
   a switch per station. The rules themselves run in the database
   (db/2026-12-24_operating_stations.sql), so every tablet and desk follows them at once.
   st: the event's stations as they are now (another desk may change them), or null = off. */

const STALE_MS = 2 * 60 * 1000
const newStation = no => ({ no, name: 'Station ' + no, auto: false, paused: false })

export default function StationSetup({ eventData, st, onEventChange, printers, cats, dishes, reload, codeBox }) {
  const ev = eventData
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [net, setNet] = useState({})       // printer id -> true: "Network" chosen, address not typed yet
  const [open, setOpen] = useState({})     // course -> its categories shown
  const [tests, setTests] = useState({})
  const [now, setNow] = useState(() => Date.now())
  const [logins, setLogins] = useState(0)  // read the station logins again
  const alive = useRef(true)
  useEffect(() => { alive.current = true; const t = setInterval(() => setNow(Date.now()), 10000); return () => { alive.current = false; clearInterval(t) } }, [])
  const desks = useStationDesks(ev.id, !!st)
  const windows = usePrinterWindows(ev.id, !!st)

  const list = (printers || []).filter(p => p.is_active !== false)
  const offNow = (printers || []).filter(switchedOff)      // failed during the service (Live Orders): others print for it
  const units = menuUnits(cats, dishes, ev.courses)
  const at = no => list.filter(p => p.station_no === no)
  const changed = () => window.dispatchEvent(new Event('ss-setup-changed')) // the Ready check above

  async function saveStations(next, extra) {
    setBusy(true); setMsg('')
    const { data, error } = await supabase.from('events').update({ stations: next, ...extra }).eq('id', ev.id).select().single()
    setBusy(false)
    if (error || !data) {
      setMsg(/stations/.test(error?.message || '') ? 'The database needs the update first: run 2026-12-24_operating_stations.sql in Supabase.' : 'Not saved: ' + (error?.message || 'try again'))
      return false
    }
    onEventChange?.(data); tellStations(ev.id, data.stations || null); changed()
    return true
  }
  const patchStation = (no, patch) => saveStations({ ...st, list: st.list.map(s => (s.no === no ? { ...s, ...patch } : s)) })

  async function savePrinter(p, patch) {
    const { error } = await supabase.from('kitchens').update(patch).eq('id', p.id)
    if (error) setMsg('Not saved: ' + error.message)
    await reload(); changed()
  }
  async function insertPrinter(no, name, what = null, ip = null) {
    const { data: cur } = await supabase.from('kitchens').select('sort_order,is_default').eq('event_id', ev.id)   // several are added in a row
    const all = cur || list
    const n = Math.max(0, ...all.map(p => p.sort_order || 0)) + 1
    const { error } = await supabase.from('kitchens').insert({ event_id: ev.id, name, prefix: 'P' + n, sort_order: n, is_active: true,
      is_default: !all.some(p => p.is_default), station_no: no, prints: what, ...(ip ? { printer_ip: ip, printer_port: 9100 } : {}) })
    if (error) setMsg('Not added: ' + error.message)
    return !error
  }

  async function turnOn() {
    // the printers the event has stay, at Station 1, printing what they print now
    const old = printsFromOldSetup(units, list, cats, !!ev.kot_per_course)
    if (!(await saveStations({ on: true, share: 'kot', list: [newStation(1)] }, { kot_per_category: true }))) return
    if (list.length) {
      for (const p of list) {
        const { error } = await supabase.from('kitchens').update({ station_no: 1, prints: old.get(p.id) }).eq('id', p.id)
        if (error) setMsg('Not saved: ' + error.message)
      }
    } else await insertPrinter(1, 'Printer 1')
    await reload(); changed()
  }
  async function turnOff() {
    if (!window.confirm('Turn operating stations off?\n\nNew KOTs print as before stations: each course or category on its printer, or at the desk. KOTs already here stay.')) return
    await saveStations(null); await reload()
  }
  async function setCount(n) {
    const have = st.list.length
    if (n === have) return
    if (n < have) {
      const gone = st.list.slice(n)
      if (!window.confirm('Remove ' + gone.map(s => s.name).join(' and ') + ' and ' + (gone.length === 1 ? 'its' : 'their') + ' printers?\n\nOpen KOTs there move to ' + st.list[0].name + '’s screen.')) return
      if (!(await saveStations({ ...st, list: st.list.slice(0, n) }))) return
      const ids = list.filter(p => gone.some(s => s.no === p.station_no)).map(p => p.id)
      if (ids.length) await supabase.from('kitchens').delete().in('id', ids)
      await dropStationLogins(ev.id, gone.map(s => s.no)); setLogins(x => x + 1)
      await reload(); changed()
      return
    }
    const add = Array.from({ length: n - have }, (_, i) => newStation(have + i + 1))
    if (!(await saveStations({ ...st, list: [...st.list, ...add] }))) return
    for (const s of add) if (!at(s.no).length) await insertPrinter(s.no, s.name + ' printer')
    // each station gets its own login (Station 1 / its PIN)
    const le = await makeStationLogins(ev.id, [...st.list, ...add].map(s => s.no))
    if (le) setMsg('The station logins were not made: ' + le)
    setLogins(x => x + 1)
    await reload(); changed()
  }
  async function removePrinter(p) {
    if (!window.confirm('Remove ' + p.name + ' from ' + stationName(st, p.station_no) + '?\n\nWhat only it prints goes to ' + st.list[0].name + '.')) return
    const { error } = await supabase.from('kitchens').delete().eq('id', p.id)
    if (error) setMsg('Not removed: ' + error.message)
    await reload(); changed()
  }

  async function toggleVirtual() {
    setBusy(true); setMsg('')
    const r = await setVirtual(ev.id, !virtual)
    setBusy(false)
    if (r.error || !r.stations) { setMsg('Not saved: ' + (r.error || 'try again')); return }
    onEventChange?.({ ...ev, stations: r.stations }); changed()
  }
  async function shareAll(mirror) {
    if (list.some(p => p.prints != null && p.prints.length) && !window.confirm(mirror ? 'Tick everything on every printer?\n\nKOTs then go to the printers one by one.' : 'Share the courses out over the ' + cols.length + ' printers?\n\nThis replaces the ticks. You can change them after.')) return
    const what = mirror ? cols.map(() => null) : shareOut(units, cols.length)
    for (let i = 0; i < cols.length; i++) {
      const { error } = await supabase.from('kitchens').update({ prints: what[i] }).eq('id', cols[i].p.id)
      if (error) setMsg('Not saved: ' + error.message)
    }
    await reload(); changed()
  }

  async function backOn(p) {
    const e = await printerBack(p.id)
    if (e) setMsg('Not saved: ' + e)
    await reload(); changed()
  }

  async function testPrint(p) {
    const usb = isUsb(p) && !virtual
    const desk = desks.find(d => d.station === p.station_no)
    if (usb && (!desk || desk.mine) && !windows.some(w => w.kitchen === p.id && w.open)) {
      // this laptop's own printer
      printKotWindow(kotAsOrder({ id: '00000000-test', created_at: new Date().toISOString(), kot_no: 'TEST', table_number: 'TEST', category_name: stationName(st, p.station_no) + ' · ' + p.name,
        items: [{ name: 'Printer test', qty: 1 }] }), false, ev.name)
      setTests(t => ({ ...t, [p.id]: { phase: 'here' } }))
      return
    }
    setTests(t => ({ ...t, [p.id]: { phase: 'sending' } }))
    const { data, error } = await supabase.from('kots').insert({ event_id: ev.id, kitchen_id: p.id, kind: 'test', station_no: p.station_no, print_status: usb ? 'station' : 'queued',
      kitchen_name: p.name, category_name: p.name, kot_no: 'TEST', items: usb ? [{ name: 'Printer test', qty: 1 }] : [], status: 'open' }).select('id').single()
    if (error || !data) { setTests(t => ({ ...t, [p.id]: { phase: 'failed', error: error?.message || 'not sent' } })); return }
    const started = Date.now()
    for (;;) {
      await new Promise(r => setTimeout(r, 1500))
      if (!alive.current) return
      const { data: row } = await supabase.from('kots').select('print_status,last_error').eq('id', data.id).maybeSingle()
      if (['printed', 'desk'].includes(row?.print_status)) { setTests(t => ({ ...t, [p.id]: { phase: 'printed' } })); return }
      if (row?.print_status === 'failed') { setTests(t => ({ ...t, [p.id]: { phase: 'failed', error: row.last_error || 'printer did not answer' } })); return }
      if (Date.now() - started > 20000) {
        await supabase.from('kots').update({ print_status: 'skipped', status: 'cancelled' }).eq('id', data.id).in('print_status', ['station', 'queued'])
        setTests(t => ({ ...t, [p.id]: { phase: 'waiting', usb } })); return
      }
    }
  }

  const virtual = virtualOn(st)
  const box = { background:'#fff', borderRadius:14, padding:'14px 16px', marginBottom:12, boxShadow:'var(--shadow)' }
  const fld = { border:'1.5px solid var(--line)', borderRadius:9, padding:'7px 10px', fontSize:13.5, minWidth:0 }
  const chip = on => ({ border:'1.5px solid ' + (on ? 'var(--ink)' : 'var(--line)'), borderRadius:999, padding:'6px 14px', fontSize:13, fontWeight:800, cursor:'pointer',
    background: on ? 'var(--ink)' : '#fff', color: on ? '#fff' : 'var(--ink)' })
  const small = { fontSize:12.5, color:'var(--ink2)', lineHeight:1.5 }

  if (!st) {
    return (
      <div style={box} data-testid="stations">
        <div style={{ display:'flex', alignItems:'center', gap:12, flexWrap:'wrap' }}>
          <div style={{ flex:1, minWidth:220 }}>
            <div style={{ fontWeight:900, fontSize:15 }}>Operating stations</div>
            <div style={{ ...small, marginTop:3 }}>
              Off: one desk, as before. Turn on for a big ground with 2 to 4 stations, or for one station with 2 or 3 printers:
              choose what prints where, share the same items one by one, and let a station print by itself.
            </div>
          </div>
          <button onClick={turnOn} disabled={busy || !printers} data-testid="stations-on"
            style={{ border:'none', borderRadius:999, padding:'9px 18px', fontSize:13.5, fontWeight:800, cursor:'pointer', background:'var(--ink)', color:'#fff' }}>Turn on</button>
        </div>
        {msg && <div style={{ marginTop:8, fontSize:12.5, color:'#B91C1C', fontWeight:700 }}>{msg}</div>}
      </div>
    )
  }

  const cols = st.list.flatMap(s => at(s.no).map(p => ({ s, p })))
  const several = cols.length > 1
  // [{ course: 'Starters' }, { course: 'Mains', cat: 'Breads' }] -> "Starters, Breads"
  const gets = l => { const n = l.map(x => x.cat || x.course || 'No course'); return n.slice(0, 5).join(', ') + (n.length > 5 ? ' + ' + (n.length - 5) + ' more' : '') }
  // who prints this item, in words
  function how(course, cat) {
    const all = cols.filter(({ p }) => prints(p.prints, course, cat))
    const anyOpen = st.list.some(s => !s.paused)
    const who = all.filter(({ s }) => !s.paused || !anyOpen)
    const first = (st.list.find(s => (!s.paused || !anyOpen) && at(s.no).length) || st.list[0]).name
    if (all.length && !who.length) return { t: all[0].s.name + ' is paused: prints at ' + first, bad: true }
    const nos = [...new Set(who.map(({ s }) => s.no))]
    if (!who.length) return { t: 'Not ticked: prints at ' + first, bad: true }
    if (nos.length > 1) return { t: 'One by one: ' + nos.map(n => stationName(st, n)).join(' → ') }
    if (who.length > 1) return { t: 'One by one: ' + who.map(({ p }) => p.name).join(' → ') }
    return { t: 'Only ' + (st.list.length > 1 ? stationName(st, nos[0]) + (at(nos[0]).length > 1 ? ' · ' + who[0].p.name : '') : who[0].p.name), plain: true }
  }
  const tick = (checked, some, onChange, label) => (
    <input type="checkbox" aria-label={label} title={label} checked={checked} ref={el => { if (el) el.indeterminate = !checked && some }} onChange={onChange}
      style={{ width:20, height:20, cursor:'pointer', accentColor:'#0F766E' }} />
  )
  const setPrints = (p, next) => savePrinter(p, { prints: next })
  const th = { padding:'8px 10px', fontSize:12.5, fontWeight:900, textAlign:'center', borderBottom:'2px solid var(--line)', background:'#F8FAFC', verticalAlign:'top', whiteSpace:'nowrap' }
  const td = { padding:'6px 10px', borderBottom:'1px solid var(--line)', textAlign:'center' }

  return (
    <div data-testid="stations">
      <div style={box}>
        <div style={{ display:'flex', alignItems:'center', gap:12, flexWrap:'wrap' }}>
          <div style={{ flex:1, minWidth:220 }}>
            <div style={{ fontWeight:900, fontSize:15 }}>1 · Operating stations</div>
            <div style={{ display:'flex', alignItems:'center', gap:6, marginTop:8, flexWrap:'wrap' }}>
              <span style={{ fontSize:13, fontWeight:800 }}>How many</span>
              {Array.from({ length: MAX_STATIONS }, (_, i) => i + 1).map(n => (
                <button key={n} data-testid={'count-' + n} disabled={busy} onClick={() => setCount(n)} style={chip(st.list.length === n)}>{n}</button>
              ))}
            </div>
            {several && (
              <div style={{ display:'flex', alignItems:'center', gap:6, marginTop:8, flexWrap:'wrap' }}>
                <span style={{ fontSize:13, fontWeight:800 }}>Same item on two</span>
                <button data-testid="share-kot" disabled={busy} onClick={() => st.share !== 'kot' && saveStations({ ...st, share: 'kot' })} style={chip(st.share !== 'order')}>KOT by KOT</button>
                <button data-testid="share-order" disabled={busy} onClick={() => st.share !== 'order' && saveStations({ ...st, share: 'order' })} style={chip(st.share === 'order')}>Order by order</button>
                <span style={small}>{st.share === 'order' ? 'All KOTs of one order go to the same place, the next order to the next.' : 'KOT 1 to the first, KOT 2 to the second, KOT 3 to the first again. Each KOT prints once.'}</span>
              </div>
            )}
          </div>
          <button onClick={turnOff} disabled={busy} data-testid="stations-off"
            style={{ border:'none', borderRadius:999, padding:'9px 18px', fontSize:13.5, fontWeight:800, cursor:'pointer', background:'#16A34A', color:'#fff' }}>ON · turn off</button>
        </div>
        <div data-testid="virtual-box" style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', marginTop:12, paddingTop:11, borderTop:'1px solid var(--line)' }}>
          <button data-testid="virtual-toggle" onClick={toggleVirtual} disabled={busy}
            style={{ border:'none', borderRadius:999, padding:'7px 14px', fontSize:12.5, fontWeight:800, cursor:'pointer', background: virtual ? '#D97706' : '#E2E8F0', color: virtual ? '#fff' : '#334155' }}>
            Virtual printers {virtual ? 'ON · back to real' : 'OFF'}</button>
          <span style={{ ...small, flex:1, minWidth:220, ...(virtual ? { color:'#92400E', fontWeight:700 } : {}) }}>{virtual
            ? 'TEST: every KOT goes to the virtual printers. Nothing prints on paper.'
            : 'To test without printers: every KOT shows on a screen, printer by printer, as it would print.'}</span>
          {virtual && <a href={virtualUrl(ev.id)} target="_blank" rel="noreferrer" data-testid="virtual-open"
            style={{ border:'1.5px solid #D97706', borderRadius:999, padding:'7px 14px', fontSize:12.5, fontWeight:800, color:'#92400E', textDecoration:'none', background:'#FFFBEB' }}>🖨 Open the virtual printers ↗</a>}
        </div>
        {msg && <div style={{ marginTop:8, fontSize:12.5, color:'#B91C1C', fontWeight:700 }}>{msg}</div>}
      </div>

      <NetPrinters eventId={ev.id} st={st} printers={list} offNow={offNow} onBack={backOn} desks={desks} windows={windows} savePrinter={savePrinter} dropPrinter={async p => { const { error } = await supabase.from('kitchens').delete().eq('id', p.id); if (error) setMsg('Not removed: ' + error.message) }}
        addPrinter={(no, n, ip) => insertPrinter(no, (st.list.length > 1 ? stationName(st, no) + ' printer ' : 'Printer ') + n, [], ip)}
        onAdded={async () => { await reload(); changed() }} />

      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(330px, 1fr))', gap:12, marginBottom:12 }}>
        {st.list.map(s => {
          const ps = at(s.no)
          const usb = ps.filter(p => isUsb(p) && !net[p.id])
          const missing = windowsMissing(usb, windows)
          const ownWindow = usb.length > 0 && usb.every(p => windows.some(w => w.kitchen === p.id && w.open))
          return (
            <div key={s.no} data-station={s.no} style={{ ...box, marginBottom:0, borderTop:'4px solid ' + (s.paused ? '#94A3B8' : '#0F766E'), minWidth:0 }}>
              <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
                <input defaultValue={s.name} key={'s' + s.no + s.name} aria-label={'Name of station ' + s.no} maxLength={24}
                  onBlur={e => { const v = e.target.value.trim(); if (v && v !== s.name) patchStation(s.no, { name: v }) }}
                  style={{ ...fld, fontWeight:900, fontSize:15, flex:1, minWidth:120 }} />
                {st.list.length > 1 && <button data-testid={'pause-' + s.no} disabled={busy} onClick={() => patchStation(s.no, { paused: !s.paused })}
                  title="A paused station gets no new KOTs; the others take them"
                  style={{ ...chip(false), padding:'6px 12px', fontSize:12.5, color: s.paused ? '#15803D' : 'var(--ink)' }}>{s.paused ? '▶ Resume' : '⏸ Pause'}</button>}
              </div>
              {s.paused && <div style={{ marginTop:6, fontSize:12.5, fontWeight:700, color:'#92400E' }}>Paused: new KOTs go to the other stations.</div>}

              <div style={{ display:'flex', alignItems:'center', gap:10, marginTop:10, flexWrap:'wrap' }}>
                <button data-testid={'auto-' + s.no} disabled={busy} onClick={() => patchStation(s.no, { auto: !s.auto })}
                  style={{ border:'none', borderRadius:999, padding:'7px 14px', fontSize:12.5, fontWeight:800, cursor:'pointer', background: s.auto ? '#16A34A' : '#E2E8F0', color: s.auto ? '#fff' : '#334155' }}>
                  Auto-print {s.auto ? 'ON' : 'OFF'}</button>
                <span style={{ ...small, flex:1, minWidth:160 }}>{s.auto
                  ? (ev.auto_assign_waiter ? 'Prints by itself. “Assign waiters automatically” is on too, so each slip has a waiter number.' : 'KOTs print as soon as the order comes in. No waiter to assign: the desk only taps Delivered.')
                  : 'KOTs print when the desk assigns the waiter.'}</span>
              </div>

              {ps.map(p => {
                const t = tests[p.id]
                const network = !isUsb(p) || net[p.id]
                const ip = String(p.printer_ip || '').trim()
                const same = ip && list.some(x => x.id !== p.id && String(x.printer_ip || '').trim() === ip)
                const fresh = p.printer_checked_at && now - new Date(p.printer_checked_at).getTime() < STALE_MS
                const win = !network && windows.find(w => w.kitchen === p.id && w.open)
                const tag = virtual ? { t:'Virtual (test)', c:'#92400E', b:'#FEF3C7' } : !network ? (win ? { t:'Own window ✓ ' + (win.printer || win.label || ''), c:'#15803D', b:'#DCFCE7' } : null) : !ip ? { t:'No address', c:'#92400E', b:'#FEF3C7' } : /^virtual/i.test(ip) ? { t:'Virtual', c:'#15803D', b:'#DCFCE7' }
                  : !fresh ? { t:'Not checked yet', c:'#475569', b:'#F1F5F9' } : ['online', 'paper_low'].includes(p.printer_status) ? { t:'Online', c:'#15803D', b:'#DCFCE7' }
                  : { t: p.printer_status === 'paper_out' ? 'Paper out' : 'Offline', c:'#B91C1C', b:'#FEE2E2' }
                return (
                  <div key={p.id} data-printer={p.name} style={{ borderTop:'1px solid var(--line)', marginTop:10, paddingTop:10 }}>
                    <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
                      <input defaultValue={p.name} key={'n' + p.id + p.name} aria-label="Printer name" maxLength={30}
                        onBlur={e => { const v = e.target.value.trim(); if (v && v !== p.name) savePrinter(p, { name: v }) }} style={{ ...fld, width:150, fontWeight:800 }} />
                      <select aria-label={'Connection of ' + p.name} value={network ? 'net' : 'usb'} style={{ ...fld, padding:'7px 8px', fontWeight:700 }}
                        onChange={e => { const v = e.target.value; setNet(n => ({ ...n, [p.id]: v === 'net' })); if (v === 'usb' && ip) savePrinter(p, { printer_ip: null }) }}>
                        <option value="usb">USB (this station’s laptop)</option>
                        <option value="net">Network (Wi-Fi / LAN)</option>
                      </select>
                      {ps.length > 1 && <button onClick={() => removePrinter(p)} style={{ border:'none', background:'none', color:'#B91C1C', fontWeight:800, fontSize:12.5, cursor:'pointer' }}>Remove</button>}
                    </div>
                    <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', marginTop:7 }}>
                      {network && <input defaultValue={ip} key={'i' + p.id + ip} aria-label={'Address of ' + p.name} placeholder="e.g. 192.168.10.201"
                        onBlur={e => { const v = e.target.value.trim(); if (v !== ip) savePrinter(p, { printer_ip: v || null, printer_port: 9100 }) }}
                        style={{ ...fld, width:160, borderColor: same ? '#DC2626' : 'var(--line)' }} />}
                      {tag && <span style={{ fontSize:11.5, fontWeight:800, color:tag.c, background:tag.b, borderRadius:999, padding:'3px 10px' }}>{tag.t}</span>}
                      <button onClick={() => testPrint(p)} disabled={(network && !ip && !virtual) || t?.phase === 'sending'}
                        style={{ border:'1.5px solid var(--ink)', background:'#fff', borderRadius:9, padding:'6px 12px', fontSize:12.5, fontWeight:800, cursor:'pointer' }}>🖨 Test print</button>
                      {t && <span style={{ fontSize:12, fontWeight:700, color: t.phase === 'printed' ? '#15803D' : t.phase === 'failed' || t.phase === 'waiting' ? '#B91C1C' : '#475569' }}>
                        {t.phase === 'sending' ? 'Sending…' : t.phase === 'printed' ? 'Printed ✓' : t.phase === 'here' ? 'Sent to this laptop’s printer' : t.phase === 'failed' ? 'Failed: ' + t.error
                          : t.usb ? 'No answer: is the desk open on this station’s laptop?' : 'No answer: does a laptop print the network printers? (see above)'}</span>}
                    </div>
                    <div data-testid="gets" style={{ fontSize:12, marginTop:6, fontWeight:700, color: Array.isArray(p.prints) && !p.prints.length ? '#B45309' : 'var(--ink2)' }}>
                      {p.prints == null ? 'Prints: everything' : !p.prints.length ? 'Nothing ticked yet: tick below what it prints' : 'Prints: ' + gets(p.prints)}</div>
                    {network && !ip && <div style={{ fontSize:12, color:'#92400E', fontWeight:700, marginTop:5 }}>Until it has an address, its KOTs print on the station’s laptop (USB).</div>}
                    {same && <div style={{ fontSize:12, color:'#B91C1C', fontWeight:700, marginTop:5 }}>Two printers have the same address.</div>}
                  </div>
                )
              })}
              {offNow.filter(p => p.station_no === s.no).map(p => (
                <div key={p.id} data-off={p.name} style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', borderTop:'1px solid var(--line)', marginTop:10, paddingTop:10, fontSize:13, fontWeight:700, color:'#92400E' }}>
                  <span style={{ flex:1, minWidth:140 }}>{p.name} is switched off for now</span>
                  <button onClick={() => backOn(p)} style={chip(false)}>Use it again</button>
                  <button onClick={() => removePrinter(p)} style={{ border:'none', background:'none', color:'#B91C1C', fontWeight:800, fontSize:12.5, cursor:'pointer' }}>Remove</button>
                </div>
              ))}
              {!ps.length && <div style={{ marginTop:10, fontSize:12.5, color:'#B91C1C', fontWeight:700 }}>No printer yet: this station gets no KOTs.</div>}
              {usb.length > 1 && !virtual && (missing.length
                ? <div data-testid={'windows-' + s.no} style={{ marginTop:8, fontSize:12.5, color:'#92400E', fontWeight:700, lineHeight:1.5, background:'#FEF3C7', borderRadius:9, padding:'7px 10px' }}>
                    {usb.length} USB printers on one laptop: open a printer window for {missing.map(p => p.name).join(' and ')}. On {s.name}’s laptop: “7 Second USB Printer” (Offline Kit) or “SmartServe Station Desk”. Until then these KOTs come out on its main printer.</div>
                : <div data-testid={'windows-' + s.no} style={{ marginTop:8, fontSize:12.5, color:'#15803D', fontWeight:700 }}>All {usb.length} USB printers are covered ✓</div>)}
              {ps.length < MAX_PRINTERS && <button data-testid={'add-printer-' + s.no} onClick={async () => { await insertPrinter(s.no, (st.list.length > 1 ? s.name + ' printer ' : 'Printer ') + (ps.length + 1), ps.length ? [] : null); await reload(); changed() }}
                style={{ marginTop:10, border:'1.5px dashed var(--line)', background:'var(--bg)', borderRadius:10, padding:'7px 13px', fontSize:12.5, fontWeight:800, cursor:'pointer' }}>+ USB printer</button>}

              {ownWindow && !virtual && usb.length === 1 && <div style={{ marginTop:8, fontSize:12.5, color:'#15803D', fontWeight:700 }}>Prints in its own window ✓ The desk stays free.</div>}
              {usb.length > 0 && !virtual && !ownWindow && (
                <div style={{ borderTop:'1px solid var(--line)', marginTop:10, paddingTop:10 }}>
                  <StationLaptop eventId={ev.id} no={s.no} name={s.name} desk={desks.find(d => d.station === s.no) || null} small />
                  {!desks.some(d => d.station === s.no) && <div style={{ ...small, fontSize:12, marginTop:5, ...(s.auto ? { color:'#B91C1C', fontWeight:700 } : {}) }}>
                    {st.list.length > 1 ? 'No laptop prints it yet. Sign in on ' + s.name + '’s laptop with its login (below): it then prints by itself.'
                      : (s.auto ? 'Needed for auto-print: ' : 'Not chosen yet: slips print where the waiter is assigned. ') + 'On ' + s.name + '’s own laptop, open Live Orders and tap this button.'}</div>}
                  {s.auto && usb.length === 1 && <div style={{ ...small, fontSize:12, marginTop:5 }}>Better: give this printer its own small window (“7 Second USB Printer” or “SmartServe Station Desk”), so that no tap on the desk is lost while a slip prints.</div>}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div style={box} data-testid="what-prints-where">
        <div style={{ display:'flex', alignItems:'baseline', gap:8, marginBottom:8, flexWrap:'wrap' }}>
          <span style={{ fontWeight:900, fontSize:15 }}>3 · What prints where</span>
          <span style={small}>Tick a course, or open it (▸) and tick only some categories. The same item ticked at two places goes one by one.</span>
          {cols.length > 1 && units.length > 0 && <span style={{ display:'flex', gap:6, marginLeft:'auto', flexWrap:'wrap' }}>
            <button data-testid="share-out" onClick={() => shareAll(false)} style={{ ...chip(false), padding:'5px 12px', fontSize:12.5 }}>Share out the courses</button>
            <button data-testid="mirror-all" onClick={() => shareAll(true)} style={{ ...chip(false), padding:'5px 12px', fontSize:12.5 }}>Everything on all, one by one</button>
          </span>}
        </div>
        <div style={{ overflowX:'auto' }}>
          <table style={{ borderCollapse:'collapse', width:'100%' }}>
            <thead><tr>
              <th style={{ ...th, textAlign:'left' }}>Course</th>
              {cols.map(({ s, p }) => (
                <th key={p.id} style={th}>
                  <div>{st.list.length > 1 ? s.name : p.name}</div>
                  {st.list.length > 1 && at(s.no).length > 1 && <div style={{ fontWeight:700, fontSize:11.5, color:'var(--ink2)' }}>{p.name}</div>}
                  <div style={{ marginTop:4, display:'flex', gap:4, justifyContent:'center' }}>
                    <button data-testid={'all-' + s.no} onClick={() => setPrints(p, null)} style={{ ...chip(p.prints == null), padding:'2px 9px', fontSize:11.5 }}>All</button>
                    <button data-testid={'none-' + s.no} onClick={() => setPrints(p, [])} style={{ ...chip(false), padding:'2px 9px', fontSize:11.5 }}>None</button>
                  </div>
                </th>
              ))}
              <th style={{ ...th, textAlign:'left' }}>Result</th>
            </tr></thead>
            <tbody>
              {units.flatMap(u => {
                const many = u.cats.length > 1
                const shown = many && open[u.course]
                const label = u.course || 'No course'
                const hows = [...new Set(u.cats.map(c => how(u.course, c).t))]
                const h = hows.length === 1 ? how(u.course, u.cats[0]) : { t: 'By category: open ▸', plain: true }
                const res = r => <td style={{ ...td, textAlign:'left', fontSize:12.5, fontWeight:700, color: r.bad ? '#B45309' : r.plain ? 'var(--ink2)' : '#0F766E' }}>{r.t}</td>
                return [
                  <tr key={'c' + u.course} data-course={label}>
                    <td style={{ ...td, textAlign:'left', fontWeight:800, fontSize:13.5 }}>
                      <span style={{ display:'flex', alignItems:'center', gap:8 }}>
                        <button onClick={() => many && setOpen(o => ({ ...o, [u.course]: !o[u.course] }))} aria-label={'Categories of ' + label} disabled={!many}
                          style={{ border:'none', background:'none', width:22, fontSize:14, cursor: many ? 'pointer' : 'default', color: many ? 'var(--ink)' : 'transparent' }}>{shown ? '▾' : '▸'}</button>
                        {ev.kot_per_course && u.course && codeBox(u.course)}
                        <span>{label}{many && <span style={{ fontWeight:600, color:'var(--ink2)', fontSize:12 }}> · {u.cats.length} categories</span>}</span>
                      </span>
                    </td>
                    {cols.map(({ s, p }) => {
                      const n = u.cats.filter(c => prints(p.prints, u.course, c)).length
                      return <td key={p.id} style={td}>{tick(n === u.cats.length, n > 0, () => setPrints(p, setCourse(p.prints, units, u.course, n !== u.cats.length)), label + ' at ' + s.name + ', ' + p.name)}</td>
                    })}
                    {res(h)}
                  </tr>,
                  ...(shown ? u.cats.map(c => (
                    <tr key={'k' + u.course + '|' + c} data-cat={c} style={{ background:'#F8FAFC' }}>
                      <td style={{ ...td, textAlign:'left', fontSize:13, fontWeight:600, paddingLeft:44 }}><span style={{ display:'flex', alignItems:'center', gap:8 }}>{!ev.kot_per_course && codeBox(c)}{c}</span></td>
                      {cols.map(({ s, p }) => {
                        const on = prints(p.prints, u.course, c)
                        return <td key={p.id} style={td}>{tick(on, false, () => setPrints(p, setCat(p.prints, units, u.course, c, !on)), c + ' at ' + s.name + ', ' + p.name)}</td>
                      })}
                      {res(how(u.course, c))}
                    </tr>
                  )) : []),
                ]
              })}
              {!units.length && <tr><td colSpan={cols.length + 2} style={{ ...td, textAlign:'left', ...small }}>No dishes yet: add the menu under the Menu tab, then tick here. Until then everything prints as ticked under All.</td></tr>}
            </tbody>
          </table>
        </div>
        <div style={{ ...small, fontSize:12, marginTop:8 }}>Changes apply to new KOTs at once, on every tablet and desk. A KOT already here can be sent to another station from its card on Live Orders (⋯).</div>
      </div>

      {st.list.length > 1 && <StationLogins ev={ev} st={st} tick={logins} style={box} />}
    </div>
  )
}

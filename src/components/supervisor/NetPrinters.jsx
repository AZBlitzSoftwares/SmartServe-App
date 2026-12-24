import { useEffect, useRef, useState } from 'react'
import { eposScan, eposTestPrint, subnetsToSearch } from '../../lib/eposPrint'
import { stationStatus, takeStation } from '../../lib/printStation'
import PrintHubDownload from './PrintHubDownload'
import { isUsb, isNet, setNetPrint, useNetPrinting, stationName, MAX_PRINTERS } from '../../lib/stations'

/* Network printers of an event with operating stations (Control > KOT printing).

   "Find printers" asks every address of this laptop's network and lists the Epson printers
   that answer; one tap adds them to a station. No address to type, no Print Hub to start:
   the desk's own page prints them (lib/printStation.js), from one laptop for all stations.
   On the event laptop that switches itself on (StationPrintRunner). */

const PRIVATE = /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01])\.)/
const hostOf = ip => String(ip || '').trim().replace(/:\d+$/, '')

// The networks to search: this laptop's own (the event laptop knows its addresses) and those of
// the printers already set; on the cloud our event router's first, then the usual ones
async function networks(printers) {
  const known = printers.filter(isNet).map(p => p.printer_ip)
  let own = []
  if (window.__SS_LOCAL__) {
    try { own = (await fetch('/ss-local.json').then(r => r.json())).ips || [] } catch { /* an older kit */ }
    if (/^\d+(\.\d+){3}$/.test(window.location.hostname)) own.push(window.location.hostname)
  }
  own = own.filter(ip => PRIVATE.test(ip) || !own.some(x => PRIVATE.test(x)))
  const a = subnetsToSearch([...known, ...own])
  if (own.length) return { nets: a.nets.slice(0, 4), all: true }
  return { nets: [...new Set([...(a.known ? a.nets : []), '192.168.10', ...subnetsToSearch([]).nets])], all: false }
}

const btn = (bg, fg, bd) => ({ border:'1.5px solid ' + (bd || bg), background:bg, color:fg, borderRadius:9, padding:'6px 12px', fontSize:12.5, fontWeight:800, cursor:'pointer', whiteSpace:'nowrap' })

export function NetPrintLine({ eventId, compact }) {
  const v = useNetPrinting(eventId, true)
  const [ask, setAsk] = useState(false)
  const [pin, setPin] = useState('')
  const [msg, setMsg] = useState('')
  if (!v) return null
  async function move() {
    const r = await takeStation(eventId, pin)
    if (r.ok) { setAsk(false); setPin(''); setMsg(''); setNetPrint(eventId, true) } else setMsg(r.error || 'Not an admin PIN.')
  }
  if (compact && (v.here || v.by)) return null
  const none = !v.here && !v.by
  return (
    <div data-testid="net-print" role={none ? 'alert' : undefined} style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', borderRadius:10, padding:'8px 12px', marginTop: compact ? 0 : 10, marginBottom: compact ? 10 : 0,
      background: none ? '#FEF2F2' : '#ECFDF5', border:'1.5px solid ' + (none ? '#FCA5A5' : '#A7F3D0'), color: none ? '#B91C1C' : '#065F46', fontSize:13, fontWeight:700 }}>
      <span style={{ flex:1, minWidth:200 }}>{v.here ? '🖨 This laptop prints the network printers of all stations ✓ Keep the desk open.'
        : v.by ? '🖨 The network printers are printed by “' + v.by + '” ✓'
        : 'No laptop prints the network printers' + (v.last ? ' (“' + v.last + '” stopped answering)' : ' yet') + '. Tap this on the laptop that is on the printers’ network, best Station 1’s.'}</span>
      {v.here && <button onClick={() => setNetPrint(eventId, false)} style={btn('#fff', '#475569', 'var(--line)')}>Stop</button>}
      {none && <button data-testid="net-print-on" onClick={() => setNetPrint(eventId, true)} style={btn('#B91C1C', '#fff')}>🖨 Print them from this laptop</button>}
      {v.by && !ask && <button onClick={() => setAsk(true)} style={btn('#fff', '#475569', 'var(--line)')}>Print from this laptop instead</button>}
      {v.by && ask && <>
        Admin PIN: <input type="password" inputMode="numeric" autoFocus value={pin} onChange={e => setPin(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && pin) move() }}
          style={{ border:'1.5px solid var(--line)', borderRadius:8, padding:'5px 8px', fontSize:13, width:90 }} />
        <button onClick={move} disabled={!pin} style={btn('var(--ink)', '#fff')}>OK</button></>}
      {msg && <span style={{ color:'#B91C1C' }}>{msg}</span>}
    </div>
  )
}

export default function NetPrinters({ eventId, st, printers, desks, windows, addPrinter, savePrinter, onAdded }) {
  const [found, setFound] = useState(null)     // null = not searched yet; [{ ip, status }]
  const [scan, setScan] = useState(null)       // the network being searched
  const [note, setNote] = useState(null)       // { bad, text }
  const [busy, setBusy] = useState('')
  const [hub, setHub] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const act = printers.filter(p => p.is_active !== false)
  const user = ip => act.find(p => hostOf(p.printer_ip) === ip)
  const at = no => act.filter(p => p.station_no === no)
  const hasNet = act.some(p => p.station_no != null && isNet(p))

  async function find() {
    setNote(null); setFound([])
    const { nets, all } = await networks(act)
    const got = []
    await eposScan(nets, {
      onProgress: n => { if (alive.current) setScan(n) },
      onFound: f => { got.push(f); got.sort((a, b) => Number(a.ip.split('.')[3]) - Number(b.ip.split('.')[3])); if (alive.current) setFound([...got]) },
      stopAfterFirstNet: !all,
    })
    if (!alive.current) return
    setScan(null)
    if (!got.length) setNote({ bad: true, text: 'No printer answered on ' + nets.slice(0, 3).map(n => n + '.x').join(', ') + (nets.length > 3 ? ' and ' + (nets.length - 3) + ' more' : '') +
      '. Check: printer switched on, its cable in the switch, the switch connected to our router, this laptop on the same router. If Chrome asked about devices on your local network, tap Allow and search again.' })
  }
  async function slip(ip) {
    setBusy(ip)
    const r = await eposTestPrint(ip, { lines: ['THIS IS PRINTER', ip, user(ip) ? user(ip).name : 'not added yet', new Date().toLocaleString('en-IN')] })
    setBusy('')
    setNote(r.ok ? { text: 'A slip with ' + ip + ' came out of that printer.' } : { bad: true, text: r.text })
  }
  /* A USB printer nobody has chosen a laptop for is only the start-up entry: it takes the first
     address; after that new printers are added. */
  async function add(ips, no) {
    setBusy('add'); setNote(null)
    const spare = desks.some(d => d.station === no) ? [] : at(no).filter(p => isUsb(p) && !windows.some(w => w.kitchen === p.id))
    let n = at(no).length, left = 0
    for (const ip of ips) {
      const p = spare.shift()
      if (p) await savePrinter(p, { printer_ip: ip, printer_port: 9100 })
      else if (n < MAX_PRINTERS) { await addPrinter(no, n + 1, ip); n++ }
      else left++
    }
    // this laptop just reached them, so it prints them (unless another one, or a Print Hub, already does)
    const who = await stationStatus(eventId).catch(() => ({ error: 'x' }))
    if (!who.error && !(who.station && who.active)) setNetPrint(eventId, true)
    setBusy('')
    await onAdded()
    setNote(left ? { bad: true, text: left + ' not added: a station has at most ' + MAX_PRINTERS + ' printers.' } : { text: 'Added to ' + stationName(st, no) + '. Now tick below what each one prints.' })
  }

  const free = (found || []).filter(f => !user(f.ip))
  const box = { background:'#fff', borderRadius:14, padding:'14px 16px', marginBottom:12, boxShadow:'var(--shadow)' }
  const small = { fontSize:12.5, color:'var(--ink2)', lineHeight:1.5 }
  return (
    <div style={box} data-testid="net-printers">
      <div style={{ display:'flex', alignItems:'center', gap:12, flexWrap:'wrap' }}>
        <div style={{ flex:1, minWidth:240 }}>
          <div style={{ fontWeight:900, fontSize:15 }}>Network printers</div>
          <div style={{ ...small, marginTop:2 }}>Cable the printers to the switch, the switch to our router, and switch them on. Then:</div>
        </div>
        <button data-testid="find-net" onClick={find} disabled={!!scan || busy === 'add'} style={{ ...btn('var(--ink)', '#fff'), padding:'9px 18px', fontSize:13.5, borderRadius:999 }}>
          {scan ? '🔎 Searching ' + scan + '.x …' : found ? '🔎 Search again' : '🔎 Find printers'}</button>
      </div>
      {found && found.length > 0 && (
        <div style={{ marginTop:10 }}>
          {found.map(f => {
            const u = user(f.ip)
            return (
              <div key={f.ip} data-found={f.ip} style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', padding:'7px 0', borderTop:'1px solid var(--line)' }}>
                <span style={{ fontWeight:900, fontSize:14, minWidth:130 }}>🖨 {f.ip}</span>
                {f.status !== 'online' && <span style={{ fontSize:12, fontWeight:800, color:'#B45309' }}>{f.status === 'paper_out' ? 'Paper out' : 'Paper low'}</span>}
                <button onClick={() => slip(f.ip)} disabled={busy === f.ip} style={btn('#fff', 'var(--ink)', 'var(--line)')}>{busy === f.ip ? 'Printing…' : 'Print a slip'}</button>
                <span style={{ flex:1 }} />
                {u ? <span style={{ fontSize:13, fontWeight:800, color:'#15803D' }}>✓ {u.station_no != null && st.list.length > 1 ? stationName(st, u.station_no) + ' · ' : ''}{u.name}</span>
                  : st.list.map(s => <button key={s.no} data-testid={'add-' + f.ip + '-' + s.no} disabled={busy === 'add'} onClick={() => add([f.ip], s.no)} style={btn('#0F766E', '#fff')}>+ {st.list.length > 1 ? s.name : 'Add'}</button>)}
              </div>
            )
          })}
          {free.length > 1 && (
            <div style={{ display:'flex', gap:8, flexWrap:'wrap', borderTop:'1px solid var(--line)', paddingTop:9 }}>
              {st.list.map(s => <button key={s.no} data-testid={'add-all-' + s.no} disabled={busy === 'add'} onClick={() => add(free.map(f => f.ip), s.no)} style={btn('#0F766E', '#fff')}>
                + Add all {free.length} {st.list.length > 1 ? 'to ' + s.name : ''}</button>)}
            </div>
          )}
        </div>
      )}
      {note && <div data-testid="net-note" style={{ marginTop:9, fontSize:12.5, fontWeight:700, lineHeight:1.5, color: note.bad ? '#B91C1C' : '#15803D' }}>{note.text}</div>}
      {hasNet && !st.virtual && <NetPrintLine eventId={eventId} />}
      <div style={{ ...small, fontSize:12, marginTop:9 }}>
        For Epson printers with LAN or Wi-Fi (TM-m30III and similar).{' '}
        <button onClick={() => setHub(h => !h)} style={{ border:'none', background:'none', padding:0, color:'#1D4ED8', fontWeight:800, fontSize:12, cursor:'pointer' }}>{hub ? 'Hide' : 'Another make?'}</button>
      </div>
      {hub && <div style={{ ...small, marginTop:4 }}>
        Type its address on the printer below and use the Print Hub instead of this laptop’s desk: Offline Kit › <b>4 Start Print Hub</b>. Tap Stop here first; only one of the two prints.
        <PrintHubDownload /></div>}
    </div>
  )
}

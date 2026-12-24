import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { stationName, stationOfRole, pauseStation, makeStationLogins } from '../../lib/stations'

/* A laptop belongs to one station: it opens on that station's KOTs and works only for them.

   Two ways to say which station: the station's own login (Control › KOT printing › Station
   logins; supervisors.role = station_2), or the event's desk login, which is asked once per
   laptop. The other stations are one deliberate step away (Help another station), for when one
   of them is closed or in trouble. The main desk sees everything, as before. */

const openWords = n => (n === 0 ? 'no open KOTs' : n === 1 ? '1 KOT open' : n + ' KOTs open')
const pill = (bg, fg, bd) => ({ border:'1.5px solid ' + (bd || bg), background:bg, color:fg, borderRadius:10, padding:'7px 13px', fontSize:13, fontWeight:800, cursor:'pointer', whiteSpace:'nowrap' })

export function StationQuestion({ st, onPick, onClose }) {
  const big = (on) => ({ width:'100%', border:'2px solid ' + (on ? '#0F766E' : 'var(--line)'), background: on ? '#0F766E' : '#fff', color: on ? '#fff' : 'var(--ink)',
    borderRadius:14, padding:'15px 16px', fontSize:18, fontWeight:900, cursor:'pointer', marginBottom:10, textAlign:'left' })
  return (
    <div role="dialog" aria-label="Which station is this laptop?" data-testid="station-question" style={{ position:'fixed', inset:0, zIndex:150, background:'rgba(15,23,42,0.6)', display:'flex', alignItems:'center', justifyContent:'center', padding:16 }}>
      <div style={{ background:'#fff', borderRadius:18, padding:'22px 20px 14px', width:'100%', maxWidth:420, maxHeight:'92vh', overflowY:'auto' }}>
        <div style={{ fontSize:20, fontWeight:900, marginBottom:4 }}>Which station is this laptop?</div>
        <div style={{ fontSize:13.5, color:'var(--ink2)', marginBottom:14, lineHeight:1.5 }}>It then shows only that station’s KOTs. This laptop remembers it.</div>
        {st.list.map(s => <button key={s.no} data-testid={'home-' + s.no} onClick={() => onPick(s.no)} style={big(true)}>{s.name}</button>)}
        <button data-testid="home-0" onClick={() => onPick(0)} style={big(false)}>Main desk
          <span style={{ display:'block', fontSize:12.5, fontWeight:600, color:'var(--ink2)', marginTop:2 }}>Sees all stations</span></button>
        {onClose && <button onClick={onClose} style={{ width:'100%', border:'none', background:'none', padding:10, fontSize:13, fontWeight:700, color:'var(--ink2)', cursor:'pointer' }}>Cancel</button>}
      </div>
    </div>
  )
}

/* The bar of a station's laptop. helping = null, else the station it looks at (0 = all).
   waiting = [{ no, n }]: other stations whose KOTs nobody takes care of. */
export function StationDeskBar({ eventId, st, home, helping, openAt, waiting, onHelp, onChange, right }) {
  const [list, setList] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const me = stationName(st, home)
  const mine = st.list.find(s => s.no === home)
  const other = helping ? st.list.find(s => s.no === helping) : null
  const others = st.list.filter(s => s.no !== home)
  const go = no => { setList(false); setMsg(''); onHelp(no) }
  async function pause(s, paused) {
    if (paused && !window.confirm('Pause ' + s.name + '?\n\nNew KOTs go to the other stations until someone taps Resume.')) return
    setBusy(true); const e = await pauseStation(eventId, s.no, paused); setBusy(false)
    setMsg(e ? 'Not saved: ' + e : '')
  }
  const canPause = s => !s.paused && st.list.some(x => x.no !== s.no && !x.paused)

  // looking at one other station and nobody touches this screen for a while: back to its own work
  useEffect(() => {
    if (!helping) return
    let t
    const again = () => { clearTimeout(t); t = setTimeout(() => onHelp(null), 180000) }
    again()
    window.addEventListener('pointerdown', again); window.addEventListener('keydown', again)
    return () => { clearTimeout(t); window.removeEventListener('pointerdown', again); window.removeEventListener('keydown', again) }
  }, [helping]) // eslint-disable-line react-hooks/exhaustive-deps

  const row = { display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', borderRadius:12, padding:'9px 13px', marginBottom:10, fontSize:13.5, fontWeight:700 }
  return (
    <>
      {helping != null ? (
        <div data-testid="helping" role="status" style={{ ...row, background:'#FEF3C7', border:'2px solid #D97706', color:'#92400E' }}>
          <span style={{ flex:1, minWidth:200 }}><b style={{ fontSize:16 }}>{helping ? other?.name || '' : 'All stations'}</b>
            {' · ' + openWords(openAt(helping))}<span style={{ display:'block', fontSize:12.5 }}>{helping ? 'You are helping ' + (other?.name || '') + '. These are not ' + me + '’s KOTs.' : 'You are looking at every station’s KOTs.'}</span></span>
          {other && (other.paused
            ? <button disabled={busy} data-testid="help-resume" onClick={() => pause(other, false)} style={pill('#fff', '#92400E', '#D97706')}>▶ Resume {other.name}</button>
            : canPause(other) && <button disabled={busy} data-testid="help-pause" onClick={() => pause(other, true)} style={pill('#fff', '#92400E', '#D97706')}>⏸ {other.name} is closed</button>)}
          <button data-testid="help-back" onClick={() => go(null)} style={{ ...pill('#0F766E', '#fff'), fontSize:14 }}>← Back to {me} ({openAt(home)} open)</button>
        </div>
      ) : (
        <div data-testid="station-bar" style={{ ...row, background:'#fff', boxShadow:'var(--shadow)', borderLeft:'6px solid #0F766E' }}>
          <span data-testid="home-name" style={{ fontSize:19, fontWeight:900, color:'#0F766E' }}>{me}</span>
          <span data-testid={'open-' + home} style={{ color:'var(--ink2)' }}>{openWords(openAt(home))}</span>
          {onChange && <button data-testid="home-change" onClick={onChange} style={{ border:'none', background:'none', color:'#1D4ED8', fontSize:12.5, fontWeight:800, cursor:'pointer', padding:'4px 2px' }}>Change</button>}
          <span style={{ flex:1 }} />
          {right}
          {!list && <button data-testid="help-open" onClick={() => setList(true)} style={pill('#fff', '#475569', 'var(--line)')}>Help another station</button>}
          {list && <>
            <span style={{ fontSize:12.5, color:'var(--ink2)' }}>Show:</span>
            {others.map(s => <button key={s.no} data-testid={'help-' + s.no} onClick={() => go(s.no)} style={pill('#fff', '#0F766E', '#0F766E')}>{s.name}{s.paused ? ' (paused)' : ''} · {openAt(s.no)} open</button>)}
            <button data-testid="help-0" onClick={() => go(0)} style={pill('#fff', '#475569', 'var(--line)')}>All stations</button>
            <button onClick={() => setList(false)} aria-label="Close" style={{ ...pill('#F1F5F9', '#475569'), padding:'7px 11px' }}>✕</button>
          </>}
        </div>
      )}
      {mine?.paused && <div role="alert" data-testid="mine-paused" style={{ ...row, background:'#FEF2F2', border:'1.5px solid #FCA5A5', color:'#B91C1C' }}>
        <span style={{ flex:1, minWidth:200 }}>{me} is paused: new KOTs go to the other stations.</span>
        <button disabled={busy} data-testid="mine-resume" onClick={() => pause(mine, false)} style={pill('#B91C1C', '#fff')}>▶ Resume {me}</button></div>}
      {helping == null && waiting.map(w => (
        <div key={w.no} role="status" data-testid={'waiting-' + w.no} style={{ ...row, background:'#FFFBEB', border:'1.5px solid #FCD34D', color:'#92400E' }}>
          <span style={{ flex:1, minWidth:200 }}>{stationName(st, w.no)} may need help: {w.n} KOT{w.n === 1 ? ' is' : 's are'} waiting there.</span>
          <button onClick={() => go(w.no)} style={pill('#92400E', '#fff')}>See {stationName(st, w.no)}</button></div>
      ))}
      {msg && <div style={{ color:'#B91C1C', fontSize:13, fontWeight:700, marginBottom:10 }}>{msg}</div>}
    </>
  )
}

/* Several printers at one station: this screen shows all of them, or one (a tablet beside a
   printer: only what came out there, to tap Delivered quickly). Each device remembers it. */
export function PrinterChips({ station, list, value, onPick, openAt, total }) {
  const chip = on => ({ border:'1.5px solid ' + (on ? '#0F766E' : 'var(--line)'), background: on ? '#0F766E' : '#fff', color: on ? '#fff' : 'var(--ink)',
    borderRadius:12, padding:'6px 16px', fontSize:14, fontWeight:900, cursor:'pointer', whiteSpace:'nowrap', lineHeight:1.25, textAlign:'center' })
  const one = (id, name, n, off) => (
    <button key={id || 'all'} data-testid={'prn-' + (id ? name : 'all')} aria-pressed={(value || null) === id} onClick={() => onPick(id)} style={chip((value || null) === id)}>
      {name}{off ? ' (off)' : ''}<span style={{ display:'block', fontSize:11.5, fontWeight:700, opacity:0.85 }}>{openWords(n)}</span></button>
  )
  return (
    <div data-testid="printer-chips" style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', background:'#fff', borderRadius:12, padding:'8px 12px', marginBottom:10, boxShadow:'var(--shadow)' }}>
      <span style={{ fontSize:13, fontWeight:900, color:'#0F172A' }}>🖨 {station ? station + ':' : 'This screen shows'}</span>
      {one(null, 'All printers', total)}
      {list.map(p => one(p.id, p.name, openAt(p.id), p.is_active === false))}
    </div>
  )
}

/* ---- Control › KOT printing › Station logins -------------------------------- */

export function StationLogins({ ev, st, tick, style }) {
  const [rows, setRows] = useState(null)
  const [msg, setMsg] = useState('')
  const [again, setAgain] = useState(0)
  const nos = st.list.map(s => s.no)
  const key = nos.join(',')
  useEffect(() => {
    let on = true
    supabase.from('supervisors').select('id,name,pin,role').eq('event_id', ev.id).like('role', 'station_%').eq('is_active', true)
      .then(({ data, error }) => { if (on) { setRows(data || []); if (error) setMsg(error.message) } })
    return () => { on = false }
  }, [ev.id, key, tick, again])
  const of = no => (rows || []).find(r => stationOfRole(r.role) === no)
  const missing = rows ? nos.filter(n => !of(n)) : []
  async function save(r, patch) {
    const { error } = await supabase.from('supervisors').update(patch).eq('id', r.id)
    setMsg(error ? 'Not saved: ' + error.message : 'Saved ✓'); setAgain(n => n + 1)
  }
  async function copy() {
    const text = [ev.name + ' · station logins', window.location.origin + '/supervisor', ...st.list.filter(s => of(s.no)).map(s => s.name + ': ' + of(s.no).name + ' · PIN ' + of(s.no).pin)].join('\n')
    try { await navigator.clipboard.writeText(text); setMsg('Copied ✓') } catch { window.prompt('Copy this:', text) }
  }
  const fld = { border:'1.5px solid var(--line)', borderRadius:9, padding:'7px 10px', fontSize:14, fontWeight:800, minWidth:0 }
  return (
    <div style={style} data-testid="station-logins">
      <div style={{ display:'flex', alignItems:'baseline', gap:8, flexWrap:'wrap', marginBottom:8 }}>
        <span style={{ fontWeight:900, fontSize:15 }}>4 · Station logins</span>
        <span style={{ fontSize:12.5, color:'var(--ink2)', lineHeight:1.5 }}>Sign in with it on that station’s laptop: it opens on its own KOTs, always. The event’s usual desk login can do everything; it asks once which station the laptop is, or Main desk.</span>
        {rows && missing.length < nos.length && <button onClick={copy} style={{ ...pill('#fff', 'var(--ink)', 'var(--line)'), marginLeft:'auto', padding:'5px 12px', fontSize:12.5 }}>Copy the logins</button>}
      </div>
      {rows && st.list.filter(s => of(s.no)).map(s => {
        const r = of(s.no)
        return (
          <div key={s.no} data-login={s.no} style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', padding:'7px 0', borderTop:'1px solid var(--line)', fontSize:13.5 }}>
            <b style={{ minWidth:130 }}>{s.name}</b>
            <label>Username <input defaultValue={r.name} key={'n' + r.name} aria-label={'Username of ' + s.name} maxLength={30} style={{ ...fld, width:140 }}
              onBlur={e => { const v = e.target.value.trim(); if (v && v !== r.name) save(r, { name: v }) }} /></label>
            <label>PIN <input defaultValue={r.pin} key={'p' + r.pin} aria-label={'PIN of ' + s.name} inputMode="numeric" maxLength={8} style={{ ...fld, width:90 }}
              onBlur={e => { const v = e.target.value.replace(/\D/g, ''); if (v.length >= 4) { if (v !== r.pin) save(r, { pin: v }) } else { e.target.value = r.pin; setMsg('A PIN has at least 4 digits.') } }} /></label>
          </div>
        )
      })}
      {missing.length > 0 && <button data-testid="make-logins" onClick={async () => { const e = await makeStationLogins(ev.id, missing); setMsg(e ? 'Not made: ' + e : ''); setAgain(n => n + 1) }}
        style={{ ...pill('#0F766E', '#fff'), marginTop:4 }}>+ Make the login{missing.length === 1 ? ' for ' + stationName(st, missing[0]) : 's for all stations'}</button>}
      {msg && <div style={{ marginTop:7, fontSize:12.5, fontWeight:700, color: /✓/.test(msg) ? '#15803D' : '#B91C1C' }}>{msg}</div>}
    </div>
  )
}

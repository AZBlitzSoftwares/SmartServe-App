import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { ownTables, tablesText, parseTables, shareOut, coverage } from '../../lib/captainTables'

/* Captains for one event - the single place they are managed.

   A captain takes orders at the table and nothing else. A waiter carries
   food and nothing else. They are deliberately separate lists rather than
   one staff table with a role column, because the KOT screen puts waiters
   into a delivery rotation and a captain must never land in it.

   Shaped like WaiterList so the two tabs read as one screen. The visible
   difference is the PIN: a captain logs in on a tablet with name and PIN,
   the way a supervisor does, so the PIN is shown here for the admin to
   read out. A waiter has no login and no PIN.

   Removal is a soft delete. Orders keep the captain against them, so the
   end of event report can still answer "who took this order" for someone
   who left at nine.

   v2.29: each captain can have tables of their own (own_tables). Their tablet
   then shows only those; a captain without any sees every table, as before. */
export default function CaptainList({ eventId, tableCount = 0 }) {
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState(false)
  const [add, setAdd] = useState({ name:'', pin:'', mobile:'' })
  const [err, setErr] = useState('')

  useEffect(() => { load() }, [eventId])

  async function load() {
    if (!eventId) return
    const { data } = await supabase.from('captains')
      .select('*').eq('event_id', eventId).eq('is_active', true).order('name')

    // Same natural sort as the waiter list: the database orders text, so
    // 01, 1, 10, 2 comes out in that order and buries captain 2 after 10.
    const num = c => {
      const m = String(c.name || '').match(/\d+/)
      return m ? parseInt(m[0], 10) : Number.MAX_SAFE_INTEGER
    }
    const sorted = [...(data || [])].sort((a, b) => {
      const d = num(a) - num(b)
      if (d !== 0) return d
      return String(a.name || '').localeCompare(String(b.name || ''))
    })
    setRows(sorted)
  }

  async function patch(c, field, value) {
    const v = (value || '').trim()
    if (field === 'pin' && !/^\d{4}$/.test(v)) {
      setErr('The PIN must be exactly 4 digits.')
      setTimeout(() => setErr(''), 3000)
      load() // put the old value back on screen
      return
    }
    if (field === 'name' && !v) { load(); return }
    setBusy(true)
    const upd = field === 'mobile' ? { mobile: v || null } : { [field]: v }
    const { error } = await supabase.from('captains').update(upd).eq('id', c.id)
    setBusy(false)
    if (error) {
      // The unique index on (event_id, name) is what fires here. Two
      // captains with the same name at one event would make the PIN login
      // ambiguous, which is why the database refuses it.
      setErr(error.message.includes('duplicate') || error.code === '23505'
        ? 'Another captain at this event already has that name.'
        : 'Could not save. Check the connection and try again.')
      setTimeout(() => setErr(''), 4000)
    }
    load()
  }

  // One captain's tables: null = none of their own (that tablet shows every table)
  async function saveTables(c, list) {
    const { error } = await supabase.from('captains').update({ own_tables: list.length ? list : null }).eq('id', c.id)
    if (error) {
      setErr('Could not save the tables of ' + c.name + '. Check the connection and try again.')
      setTimeout(() => setErr(''), 4000)
    }
    await load()
    window.dispatchEvent(new Event('ss-setup-changed'))
    return !error
  }

  // Tables per captain, or everyone back to all tables: all captains in one go
  async function saveAll(plan) {
    setBusy(true)
    const res = await Promise.all(plan.map(({ captain, tables }) =>
      supabase.from('captains').update({ own_tables: tables.length ? tables : null }).eq('id', captain.id)))
    setBusy(false)
    const failed = plan.filter((_, i) => res[i].error)
    if (failed.length) {
      setErr('Not saved for ' + failed.map(x => x.captain.name).join(', ') + '. Check the connection and try again.')
      setTimeout(() => setErr(''), 8000)
    }
    await load()
    window.dispatchEvent(new Event('ss-setup-changed'))
    return !failed.length
  }

  // The database update of v2.29 (one column) may not have been run yet
  const ready = !rows.length || 'own_tables' in rows[0]

  async function removeOne(c) {
    if (!window.confirm('Remove captain ' + c.name + '?\n\nOrders they already took keep their name in the report.')) return
    setBusy(true)
    await supabase.from('captains').update({ is_active:false }).eq('id', c.id)
    setBusy(false); load()
    window.dispatchEvent(new Event('ss-setup-changed'))
  }

  async function create() {
    const name = add.name.trim()
    const pin  = add.pin.trim()
    if (!name) return
    if (!/^\d{4}$/.test(pin)) {
      setErr('The PIN must be exactly 4 digits.')
      setTimeout(() => setErr(''), 3000)
      return
    }
    setBusy(true)
    const { error } = await supabase.from('captains').insert({
      event_id: eventId, name, pin, mobile: add.mobile.trim() || null, is_active: true
    })
    setBusy(false)
    if (error) {
      setErr(error.code === '23505'
        ? 'A captain called "' + name + '" already exists at this event.'
        : 'Could not add. ' + error.message)
      setTimeout(() => setErr(''), 4000)
      return
    }
    setAdd({ name:'', pin:'', mobile:'' })
    load()
    window.dispatchEvent(new Event('ss-setup-changed')) // the Ready check above counts captains
  }

  const fld = { width:'100%', border:'1px solid var(--line)', borderRadius:7,
    padding:'5px 8px', fontSize:12, fontFamily:'Manrope, sans-serif', outline:'none',
    background:'#fff', boxSizing:'border-box' }

  return (
    <>
      <style>{`
        /* Columns rather than grid, matching the waiter and table lists:
           fills downwards so 01-07 reads as one column instead of zigzagging. */
        .ss-cgrid { column-count:3; column-gap:6px; }
        .ss-cgrid > div {
          break-inside:avoid; -webkit-column-break-inside:avoid; page-break-inside:avoid;
          margin-bottom:6px;
        }
        @media (max-width: 900px) { .ss-cgrid { column-count:2; } }
        @media (max-width: 560px) { .ss-cgrid { column-count:1; } }
      `}</style>

      <div style={{ background:'#EFF6FF', border:'1px solid #BFDBFE', borderRadius:12,
        padding:'10px 14px', marginBottom:12, fontSize:12, color:'#1d4ed8', lineHeight:1.55 }}>
        💡 <strong>Captain login:</strong> on the tablet, Username = Name · Password = PIN.
        The event is found automatically — captains never type an event name.
      </div>

      {err && (
        <div style={{ background:'#FEF2F2', border:'1px solid #FECACA', color:'#B91C1C',
          borderRadius:10, padding:'9px 13px', fontSize:12, fontWeight:700, marginBottom:12 }}>
          {err}
        </div>
      )}

      <div style={{ display:'grid', gridTemplateColumns:'repeat(2, 1fr)', gap:6, marginBottom:8 }}>
        {[['Captains', rows.length, '#2563EB'],
          ['Taking orders', rows.length ? 'Ready' : '—', '#6B7280']].map(([label, n, c]) => (
          <div key={label} style={{ background:'#fff', borderRadius:10, padding:'5px 8px',
            textAlign:'center', boxShadow:'var(--shadow)' }}>
            <div style={{ fontSize:17, fontWeight:900, color:c }}>{n}</div>
            <div style={{ fontSize:9, fontWeight:700, color:'var(--ink2)',
              textTransform:'uppercase', letterSpacing:'0.4px' }}>{label}</div>
          </div>
        ))}
      </div>

      {rows.length === 0 && (
        <div style={{ textAlign:'center', padding:'28px 0', color:'var(--ink2)', fontSize:13,
          lineHeight:1.6 }}>
          No captains yet. Add the first one below.<br />
          <span style={{ fontSize:12, color:'#999' }}>
            Without a captain, nobody can log in to take orders at this event.
          </span>
        </div>
      )}

      {rows.length > 0 && <TablesPerCaptain rows={rows} total={tableCount} ready={ready} busy={busy} onSave={saveAll} />}

      <div className="ss-cgrid">
        {rows.map(c => (
          <div key={c.id} style={{ background:'#fff', borderRadius:10, padding:'6px 8px',
            boxShadow:'var(--shadow)', borderLeft:'3px solid #2563EB' }}>
            <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:4 }}>
              <input defaultValue={c.name || ''} disabled={busy} placeholder="Name"
                onBlur={e => { const v = e.target.value.trim()
                  if (v && v !== c.name) patch(c, 'name', v) }}
                style={{ ...fld, flex:1, minWidth:0, fontSize:13, fontWeight:800, padding:'3px 6px' }} />
              <button onClick={() => removeOne(c)} disabled={busy}
                title="Remove captain"
                style={{ flexShrink:0, background:'none', border:'none', color:'#DC2626',
                  fontSize:14, cursor:'pointer', padding:0, lineHeight:1 }}>&times;</button>
            </div>

            <div style={{ display:'flex', gap:5 }}>
              {/* The PIN is shown, not masked. An admin reading it out to a
                  captain across a room is the actual use, and hiding it would
                  only mean writing it on paper instead. */}
              <input defaultValue={c.pin || ''} disabled={busy} inputMode="numeric" maxLength={4}
                placeholder="PIN"
                onBlur={e => { const v = e.target.value.trim()
                  if (v !== c.pin) patch(c, 'pin', v) }}
                style={{ ...fld, flex:'3 1 0', minWidth:0, fontSize:11, padding:'3px 6px',
                  letterSpacing:'2px', fontWeight:800, textAlign:'center' }} />
              {c.mobile ? (
                <a href={'tel:' + c.mobile} title={'Call ' + c.mobile}
                  style={{ flex:'5 1 0', minWidth:0, background:'#DBEAFE',
                    border:'1px solid #93C5FD', color:'#1d4ed8', borderRadius:6,
                    padding:'3px 6px', fontSize:10, fontWeight:800, textDecoration:'none',
                    whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis',
                    textAlign:'center', display:'block', lineHeight:'16px' }}>
                  ☎ {c.mobile}
                </a>
              ) : (
                <input defaultValue="" placeholder="Mobile" type="tel" disabled={busy}
                  onBlur={e => { if (e.target.value.trim()) patch(c, 'mobile', e.target.value) }}
                  style={{ ...fld, flex:'5 1 0', minWidth:0, fontSize:11, padding:'3px 6px' }} />
              )}
            </div>

            {ready && tableCount > 0 && (
              <CaptainTables key={tablesText(ownTables(c, tableCount))} c={c} total={tableCount} fld={fld} busy={busy} onSave={saveTables} />
            )}
          </div>
        ))}
      </div>

      <div style={{ display:'flex', gap:6, marginTop:12, paddingTop:12,
        borderTop:'1px solid var(--line)', alignItems:'center', flexWrap:'wrap' }}>
        <input value={add.name} onChange={e => setAdd(p => ({ ...p, name:e.target.value }))}
          placeholder="Captain name e.g. C1 or Imran" style={{ ...fld, flex:1, minWidth:140 }}
          onKeyDown={e => { if (e.key === 'Enter') create() }} />
        <input value={add.pin} inputMode="numeric" maxLength={4}
          onChange={e => setAdd(p => ({ ...p, pin:e.target.value.replace(/\D/g,'').slice(0,4) }))}
          placeholder="4-digit PIN" style={{ ...fld, width:110, letterSpacing:'2px', fontWeight:800 }}
          onKeyDown={e => { if (e.key === 'Enter') create() }} />
        <input value={add.mobile} onChange={e => setAdd(p => ({ ...p, mobile:e.target.value }))}
          placeholder="Mobile" type="tel" style={{ ...fld, width:130 }}
          onKeyDown={e => { if (e.key === 'Enter') create() }} />
        <button onClick={create} disabled={busy || !add.name.trim() || add.pin.length !== 4}
          style={{ background: (add.name.trim() && add.pin.length === 4) ? 'var(--ink)' : '#E5E7EB',
            color:'#fff', border:'none', borderRadius:8, padding:'8px 18px', fontSize:13,
            fontWeight:800,
            cursor: (add.name.trim() && add.pin.length === 4) ? 'pointer' : 'not-allowed' }}>Add</button>
      </div>
    </>
  )
}

/* Tables per captain: one number and one button. The first captain gets the
   first tables, the next one the tables after them, in the order of the list
   below. What it will give is shown before anything is saved. */
function TablesPerCaptain({ rows, total, ready, busy, onSave }) {
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState('')
  const cov = coverage(rows, total)
  // Shown until the admin types a number: what is set now, else a fair share
  const now = cov.used ? Math.max(...rows.map(c => ownTables(c, total).length))
    : Math.max(1, Math.ceil((total || 1) / rows.length))
  const per = draft === '' ? now : Math.min(total || 1, Math.max(1, parseInt(draft, 10) || 1))
  const plan = shareOut(rows, total, per)
  const given = plan.filter(p => p.tables.length)
  const left = Math.max(0, total - rows.length * per)
  const same = cov.used && plan.every(p => p.tables.join() === ownTables(p.captain, total).join())
  const label = p => p.captain.name + ': ' + tablesText(p.tables)
  const names = given.length > 4 ? [...given.slice(0, 3).map(label), '…', label(given[given.length - 1])] : given.map(label)
  const say = t => { setNote(t); setTimeout(() => setNote(''), 4000) }

  async function assign() {
    if (busy || same) return
    if (cov.used && !window.confirm('Give every captain ' + per + (per === 1 ? ' table' : ' tables') + '?\n\nThis replaces the tables set now.')) return
    if (await onSave(plan)) { setDraft(''); say('Saved. The captain tablets follow by themselves.') }
  }
  async function clear() {
    if (!window.confirm('Remove the tables from every captain?\n\nAll captains then see all tables, as before.')) return
    if (await onSave(rows.map(captain => ({ captain, tables: [] })))) { setDraft(''); say('Every captain sees all tables again.') }
  }

  const box = { background:'#fff', borderRadius:12, padding:'12px 14px', marginBottom:10, boxShadow:'var(--shadow)' }
  const step = { width:38, height:40, borderRadius:10, border:'1.5px solid var(--line)', background:'#fff', fontSize:18, fontWeight:800, cursor:'pointer' }
  const strip = (bg, line, fg) => ({ background:bg, border:'1px solid ' + line, color:fg, borderRadius:9, padding:'7px 11px', fontSize:12.5, fontWeight:700, marginTop:10, lineHeight:1.5 })
  const AMBER = ['#FFFBEB', '#FDE68A', '#92400E'], GREEN = ['#F0FDF4', '#BBF7D0', '#15803D']

  if (!ready || !total) return (
    <div style={box} data-testid="tpc">
      <div style={{ fontSize:14, fontWeight:900 }}>Tables per captain</div>
      <div style={strip(...AMBER)}>
        {!ready ? 'Needs one database update first: run 2026-12-25_captain_tables.sql in the Supabase SQL Editor, then tap Refresh.'
          : 'Set the number of tables first, under Tables below.'}
      </div>
    </div>
  )
  return (
    <div style={box} data-testid="tpc">
      <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
        <div style={{ flex:'1 1 240px', minWidth:0 }}>
          <div style={{ fontSize:14, fontWeight:900 }}>Tables per captain</div>
          <div style={{ fontSize:12, color:'var(--ink2)', marginTop:3, lineHeight:1.5 }}>
            Each captain's tablet shows only their own tables. Track still finds every table.
          </div>
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:6, flexShrink:0 }}>
          <button onClick={() => setDraft(String(Math.max(1, per - 1)))} disabled={busy} title="One fewer" style={step}>−</button>
          <input inputMode="numeric" value={draft === '' ? String(now) : draft === '0' ? '' : draft} disabled={busy} aria-label="Tables per captain"
            onChange={e => setDraft(e.target.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 3) || '0')}
            onFocus={e => e.target.select()}
            onKeyDown={e => { if (e.key === 'Enter') assign() }}
            style={{ width:64, height:40, borderRadius:10, border:'1.5px solid var(--line)', textAlign:'center', fontSize:16,
              fontWeight:800, fontFamily:'Manrope, sans-serif', outline:'none', boxSizing:'border-box' }} />
          <button onClick={() => setDraft(String(Math.min(total, per + 1)))} disabled={busy} title="One more" style={step}>+</button>
          <button onClick={assign} disabled={busy || same}
            style={{ height:40, padding:'0 18px', borderRadius:10, border:'none', fontSize:13, fontWeight:800,
              background: same ? '#E5E7EB' : 'var(--ink)', color: same ? '#9CA3AF' : '#fff',
              cursor: busy ? 'wait' : same ? 'default' : 'pointer' }}>{busy ? 'Saving…' : 'Assign tables'}</button>
        </div>
      </div>

      {/* What the button will do - not shown over tables set by hand until a number is chosen */}
      {!same && (!cov.used || draft !== '') && (
        <div data-testid="tpc-plan" style={{ fontSize:12.5, fontWeight:700, marginTop:10, lineHeight:1.6 }}>
          {names.join('  ·  ')}
          {left > 0 && <span style={{ color:'#B45309' }}>
            {'  ·  '}{left === 1 ? 'table ' + total + ' is' : 'tables ' + (total - left + 1) + '–' + total + ' are'} left without a captain</span>}
          {given.length < rows.length && <span style={{ color:'var(--ink2)' }}>
            {'  ·  '}{rows.length - given.length} captain{rows.length - given.length === 1 ? ' gets' : 's get'} no own tables and see{rows.length - given.length === 1 ? 's' : ''} all</span>}
        </div>
      )}

      {note && <div style={strip('#DCFCE7', '#86EFAC', '#15803D')}>✓ {note}</div>}

      {cov.used && (
        <div data-testid="tpc-now" style={strip(...(cov.none.length ? AMBER : GREEN))}>
          {cov.none.length
            ? (cov.none.length === 1 ? 'Table ' : 'Tables ') + tablesText(cov.none) + (cov.none.length === 1 ? ' has' : ' have') + ' no captain.'
            : '✓ Every table has a captain.'}
          {cov.free.length > 0 && ' ' + cov.free.map(c => c.name).join(', ') + (cov.free.length === 1 ? ' has no own tables and sees' : ' have no own tables and see') + ' all.'}
          {cov.shared.length > 0 && ' Shared: ' + cov.shared.map(x => 'table ' + x.table + ' (' + x.names.join(', ') + ')').join(' · ') + '.'}
          <button onClick={clear} disabled={busy} style={{ background:'none', border:'none', padding:0, marginLeft:8, fontFamily:'Manrope, sans-serif',
            fontSize:12.5, fontWeight:800, color:'inherit', textDecoration:'underline', cursor:'pointer' }}>Show all tables to everyone</button>
        </div>
      )}
    </div>
  )
}

/* One captain's tables: choose from which table to which, or type the numbers
   ("61-63, 70"). Both save by themselves and always show the same thing. */
function CaptainTables({ c, total, fld, busy, onSave }) {
  const own = ownTables(c, total)
  const run = own.length > 0 && own[own.length - 1] - own[0] === own.length - 1   // one unbroken range
  const [text, setText] = useState(tablesText(own))
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)
  const off = busy || saving

  async function save(list) {
    setErr('')
    if (list.join() === own.join()) { setText(tablesText(own)); return }
    setSaving(true)
    const ok = await onSave(c, list)
    setSaving(false)
    if (!ok) setText(tablesText(own))
  }
  const range = (a, b) => save(Array.from({ length: b - a + 1 }, (_, i) => a + i))
  function typed() {
    const r = parseTables(text, total)
    if (r.error) { setErr(r.error); return }
    save(r.list)
  }

  const from = run ? own[0] : '', to = run ? own[own.length - 1] : ''
  const sel = { ...fld, width:'auto', flex:'1 1 0', minWidth:0, fontSize:12, fontWeight:800, padding:'3px 2px' }
  const nums = a => Array.from({ length: total - a + 1 }, (_, i) => a + i)
  return (
    <div data-testid="cap-tables" style={{ marginTop:5 }}>
      <div style={{ display:'flex', alignItems:'center', gap:5, fontSize:11, fontWeight:700, color:'var(--ink2)' }}>
        <span style={{ flexShrink:0 }}>Tables</span>
        <select value={from} disabled={off} aria-label={'First table of ' + c.name} style={sel}
          onChange={e => { const a = Number(e.target.value); if (!a) save([]); else range(a, to && to >= a ? to : a) }}>
          <option value="">{own.length && !run ? '…' : 'All'}</option>
          {nums(1).map(n => <option key={n} value={n}>{n}</option>)}
        </select>
        <span style={{ flexShrink:0 }}>to</span>
        <select value={to} disabled={off || !from} aria-label={'Last table of ' + c.name} style={sel}
          onChange={e => range(from, Number(e.target.value))}>
          {from ? nums(from).map(n => <option key={n} value={n}>{n}</option>) : <option value="">–</option>}
        </select>
        <input value={text} disabled={off} placeholder="or 1, 2, 3" aria-label={'Table numbers of ' + c.name}
          onChange={e => { setText(e.target.value); setErr('') }}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
          onBlur={typed}
          style={{ ...fld, flex:'2 1 0', minWidth:0, fontSize:12, fontWeight:800, padding:'3px 6px', borderColor: err ? '#DC2626' : 'var(--line)' }} />
      </div>
      {err && <div style={{ fontSize:11, fontWeight:700, color:'#B91C1C', marginTop:3 }}>{err}</div>}
    </div>
  )
}

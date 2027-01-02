/* Smart Serve Maestro - Delivery screen (role screen_deliver): every kitchen's KOTs in one list,
   with search and Delivered, for the people who tick off the plates that left the kitchens. One
   sign-in (made in Event set-up › Big screens) works on several tablets at the same time.

     In progress   the open KOTs of all kitchens, the oldest first; one kitchen alone with its
                   button; Search finds a KOT by number, table, cover or dish
     Delivered     one tap: the KOT leaves every tablet, the barker's screen and the desk. When two
                   tablets tap the same KOT it is delivered once (ms_deliver)
   Delivered by mistake: Delivered list › Back to open (two taps). Nothing else can be changed
   from here: no reprint, no sold out, no settings. */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import logo from '../assets/janus_logo.jpg'
import './maestro.css'
import { lateMinutes, useLive, useNow, rpc, rpcRetry, errText, mmss, clockText, coursesOf, shortCourses, splitNote, kotMatches, tc } from './msData'

const COLS = 'id,kot_no,kitchen_id,table_number,cover_no,course,fired_at,created_at,barker,items,guest_note,guest_allergy,vip_name,is_remake,print_status,stage,status,stage_by,served_at,dispatched_at'
const DONE_MAX = 400      // newest in the Delivered list
const STEP = 30            // cards drawn at a time; the rest follow while scrolling (Search finds all)
const SEEN_MS = 5000      // a KOT no kitchen screen has taken after this is marked as seen here

const doneAt = k => k.dispatched_at || k.served_at
const sinceIso = () => new Date(Date.now() - 18 * 3600e3).toISOString()
const serial = (a, b) => new Date(a.fired_at || a.created_at) - new Date(b.fired_at || b.created_at) || String(a.kot_no).localeCompare(String(b.kot_no))

export default function DeliveryScreen({ eventData, user }) {
  const ev = eventData
  const by = user?.name || 'Delivery'
  const now = useNow(1000)
  const [view, setView] = useState('open')          // open | done
  const [kitchen, setKitchen] = useState('all')     // all | kitchen id | over
  const [search, setSearch] = useState('')
  const [toast, setToast] = useState(null)
  const [gone, setGone] = useState(() => new Set()) // delivered here, not back from the server yet
  const box = useRef(null)
  const starting = useRef(new Set())

  // an unchanged KOT stays the same object after a reload, so its card is not drawn again
  const kept = useRef(new Map())
  const keep = rows => {
    const next = new Map()
    const out = rows.map(r => {
      const sig = JSON.stringify(r)
      const was = kept.current.get(r.id)
      const row = was && was.sig === sig ? was.row : r
      next.set(r.id, { sig, row })
      return row
    })
    kept.current = next
    return out
  }

  const viewRef = useRef(view)
  viewRef.current = view
  const q = useLive(async () => {
    const since = sinceIso()
    const full = viewRef.current === 'done'
    const [evr, kitchens, open, done] = await Promise.all([
      supabase.from('events').select('*').eq('id', ev.id).maybeSingle(),
      supabase.from('kitchens').select('*').eq('event_id', ev.id).eq('is_active', true).order('sort_order'),
      supabase.from('kots').select(COLS).eq('event_id', ev.id).eq('kind', 'order').eq('status', 'open')
        .neq('stage', 'dispatched').is('served_at', null).gte('created_at', since).order('fired_at'),
      // in full only while the Delivered list is open; otherwise only counted
      full
        ? supabase.from('kots').select(COLS).eq('event_id', ev.id).eq('kind', 'order').eq('status', 'delivered')
          .gte('created_at', since).order('dispatched_at', { ascending: false, nullsFirst: false }).limit(DONE_MAX)
        : supabase.from('kots').select('kitchen_id').eq('event_id', ev.id).eq('kind', 'order').eq('status', 'delivered').gte('created_at', since).limit(5000),
    ])
    for (const r of [kitchens, open, done]) if (r.error) throw r.error
    return { ev: evr.data || ev, kitchens: kitchens.data || [], open: keep(open.data || []), done: done.data || [], full }
  }, { eventId: ev.id, tables: ['kots', 'kitchens'], intervalMs: 3000, minGapMs: 1000,
    laptop: { keys: [`kt:${ev.id}`, `ks:${ev.id}`, 'p:event'], gapMs: 250, safetyMs: 45000 } })

  const d = q.data
  const reloadQ = q.refresh
  useEffect(() => { if (view === 'done') reloadQ() }, [view, reloadQ])
  useEffect(() => {
    if (!d || !gone.size) return
    const still = new Set(d.open.map(k => k.id))
    if ([...gone].some(id => !still.has(id))) setGone(g => new Set([...g].filter(id => still.has(id))))
  }, [d]) // eslint-disable-line react-hooks/exhaustive-deps

  const E = d?.ev || ev
  const kitchens = d?.kitchens || []
  const kById = Object.fromEntries(kitchens.map(k => [k.id, k]))
  const crsLabel = useMemo(() => shortCourses([...coursesOf(E), ...(d?.open || []).map(k => k.course)]), [d, E])
  const age = k => now - new Date(k.fired_at || k.created_at).getTime()
  const isOver = k => age(k) >= lateMinutes(kById[k.kitchen_id], E) * 60000

  const open = useMemo(() => (d?.open || []).filter(k => !gone.has(k.id)).sort(serial), [d, gone])
  const over = open.filter(isOver)
  const inScope = k => kitchen === 'all' || (kitchen === 'over' ? isOver(k) : k.kitchen_id === kitchen)
  const shown = open.filter(k => inScope(k) && kotMatches(k, search))

  // No kitchen screen has taken a KOT (barkers working from the slips only): it is in progress
  // from here, the same step the barker's screen does, so the desk does not miss it
  useEffect(() => {
    const ids = (d?.open || []).filter(k => ['new', 'received'].includes(k.stage) && !starting.current.has(k.id)
      && Date.now() - new Date(k.fired_at || k.created_at).getTime() > SEEN_MS).map(k => k.id)
    if (!ids.length) return
    ids.forEach(id => starting.current.add(id))
    const at = new Date().toISOString()
    supabase.from('kots').update({ stage: 'in_prep', received_at: at, in_prep_at: at }).in('id', ids).in('stage', ['new', 'received'])
      .then(({ error }) => { if (error) ids.forEach(id => starting.current.delete(id)) }, () => ids.forEach(id => starting.current.delete(id)))
  }, [d, Math.floor(now / 5000)]) // eslint-disable-line react-hooks/exhaustive-deps

  // A number that is not in progress any more: say when it was delivered
  const [found, setFound] = useState(null)
  const nothing = view === 'open' && !!search.trim() && !!d && !shown.length
  useEffect(() => {
    setFound(null)
    const n = (search.match(/(\d+)\s*$/) || [])[1]
    if (!nothing || !n) return undefined
    let alive = true
    const t = setTimeout(async () => {
      const r = await supabase.from('kots').select('id,kot_no,table_number,cover_no,dispatched_at,served_at,stage_by').eq('event_id', ev.id)
        .eq('kind', 'order').eq('status', 'delivered').gte('created_at', sinceIso()).ilike('kot_no', `%${n}`).limit(60)
      if (alive && !r.error) setFound((r.data || []).filter(k => kotMatches(k, search)).slice(0, 8))
    }, 250)
    return () => { alive = false; clearTimeout(t) }
  }, [nothing, search, ev.id])

  async function deliver(k) {
    if (gone.has(k.id)) return
    setGone(g => new Set(g).add(k.id))
    // the search is done with when nothing else it found is left: ready for the next number
    if (search && !shown.some(x => x.id !== k.id)) setSearch('')
    try {
      const r = await rpcRetry('ms_deliver', { p_kot_ids: [k.id], p_by: by }, { tries: 5, timeoutMs: 8000 })
      setToast({ text: r?.already?.length ? `${k.kot_no} was already delivered` : `${k.kot_no} · ${tc(k.table_number, k.cover_no)} delivered` })
      q.reload()
    } catch (e) {
      setToast({ text: `${k.kot_no} not saved as delivered: ${errText(e)}`, err: true })
      setGone(g => { const n = new Set(g); n.delete(k.id); return n })
    }
  }
  const [busy, setBusy] = useState(null)
  async function reopen(k) {
    setBusy(k.id)
    setGone(g => { if (!g.has(k.id)) return g; const n = new Set(g); n.delete(k.id); return n })
    try {
      await rpc('ms_kot_stage', { p_kot_id: k.id, p_stage: 'in_prep', p_by: by })
      await rpc('ms_serve', { p_kot_ids: [k.id], p_undo: true })
      setToast({ text: `${k.kot_no} is back in progress` })
      await q.refresh()
    } catch (e) { setToast({ text: errText(e), err: true }) }
    setBusy(null)
  }

  // the same function for every card, however often this screen is drawn
  const deliverRef = useRef(deliver)
  useLayoutEffect(() => { deliverRef.current = deliver })
  const onDeliver = useCallback(k => deliverRef.current(k), [])

  // the first cards at once, more while scrolling; back to the first ones after a search or another kitchen
  const grid = useRef(null)
  const [limit, setLimit] = useState(STEP)
  useEffect(() => { setLimit(STEP); if (grid.current) grid.current.scrollTop = 0 }, [search, kitchen, view])
  const onScroll = e => { const g = e.currentTarget; if (g.scrollTop + g.clientHeight * 2 > g.scrollHeight) setLimit(n => (n < shown.length ? n + STEP : n)) }
  // the timers on the cards, written straight into them once a second
  useLayoutEffect(() => {
    for (const el of grid.current?.querySelectorAll('.tm') || []) { const t = mmss(now - Number(el.dataset.at)); if (el.textContent !== t) el.textContent = t }
  })

  const doneList = (d?.full ? d.done : []).filter(k => (kitchen === 'all' || kitchen === 'over' || k.kitchen_id === kitchen) && kotMatches(k, search))
  const count = id => open.filter(k => k.kitchen_id === id).length
  const chip = (id, label, n, cls = '') => (
    <button key={id} className={'chip' + cls + (kitchen === id ? ' a' : '')} aria-pressed={kitchen === id} onClick={() => setKitchen(id)}>{label}{view === 'open' && <b>{n}</b>}</button>
  )

  return (
    <div className="ms kd dv">
      <div className="top">
        <div className="ttl">
          <div className="lg"><img src={logo} alt="Janu's Smart Serve" /></div>
          <h1>Delivery<span>{E.name}</span></h1>
        </div>
        <div className="srch">
          <input ref={box} value={search} onChange={e => setSearch(e.target.value)} placeholder="Search KOT no., T7, C3 or dish" aria-label="Search KOTs"
            inputMode="search" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          {search && <button onClick={() => { setSearch(''); box.current?.focus() }} title="Clear">✕</button>}
        </div>
        <div className="seg">
          <button className={view === 'open' ? 'a' : ''} onClick={() => setView('open')}>In progress · {open.length}</button>
          <button className={view === 'done' ? 'a' : ''} onClick={() => setView('done')}>Delivered list</button>
        </div>
        <div className="rt">
          {!q.online && <span className="off">Not connected · retrying</span>}
          <span className="clock">{clockText(new Date(now))}</span>
        </div>
      </div>

      <div className="fl-row">
        {chip('all', 'All kitchens', open.length)}
        {kitchens.map(k => chip(k.id, k.name, count(k.id)))}
        {view === 'open' && chip('over', 'Late', over.length, ' ov')}
      </div>

      {!d ? <div className="empty">Loading the orders…</div> : view === 'done' ? (
        <div className="donev"><div className="dtw">
          {!d.full ? <div className="empty">Loading…</div> : doneList.length ? (
            <table className="dtab">
              <thead><tr><th>KOT</th><th>Table</th><th>Kitchen</th><th>Dish</th><th>Picked up</th><th>Delivered</th><th /></tr></thead>
              <tbody>
                {doneList.map(k => (
                  <tr key={k.id}>
                    <td><b className="dsn">{k.kot_no}</b></td>
                    <td>{tc(k.table_number, k.cover_no)}</td>
                    <td>{kById[k.kitchen_id]?.name || ''}</td>
                    <td className="dl">{(k.items || []).map(it => `${it.qty > 1 ? it.qty + ' × ' : ''}${it.name}`).join(', ')}</td>
                    <td>{k.fired_at ? clockText(new Date(k.fired_at)) : '–'}</td>
                    <td>{doneAt(k) ? clockText(new Date(doneAt(k))) : '–'}{k.stage_by ? <small> · {k.stage_by}</small> : null}</td>
                    <td className="ac"><div><BackToOpen busy={!!busy} onBack={() => reopen(k)} /></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="empty">{search ? 'No delivered KOT matches the search.' : 'Nothing delivered yet.'}</div>}
        </div></div>
      ) : (
        <div className="grid-k" ref={grid} onScroll={onScroll}>
          {shown.slice(0, limit).map(k => <Card key={k.id} k={k} kitchen={kById[k.kitchen_id]?.name || ''} crs={k.course ? crsLabel(k.course) : ''} late={isOver(k)} onDeliver={onDeliver} />)}
          {!shown.length && (
            <div className="empty">
              {search.trim() ? <>No KOT in progress matches “{search.trim()}”.{found?.length > 0 && (
                <div className="dvf">{found.map(k => <div key={k.id}><b>{k.kot_no}</b> · {tc(k.table_number, k.cover_no)} was delivered at {doneAt(k) ? clockText(new Date(doneAt(k))) : '–'}{k.stage_by ? ` · ${k.stage_by}` : ''}</div>)}</div>
              )}</> : kitchen === 'over' ? 'Nothing is late.' : kitchen === 'all' ? 'No KOTs in progress. New KOTs appear here by themselves.' : `Nothing in progress in ${kById[kitchen]?.name || 'this kitchen'}.`}
            </div>
          )}
        </div>
      )}
      <div className="foot">
        <span>{view === 'done' ? `The newest ${DONE_MAX} delivered KOTs` : shown.length > limit ? `Oldest first · scroll for all ${shown.length}` : 'Oldest first · tap Delivered when the plate has gone to the table'}</span>
      </div>
      {toast && <Toast toast={toast} onClose={() => setToast(null)} />}
    </div>
  )
}

// One KOT. Drawn again only when something on it changes (its timer is written by the screen).
const Card = memo(function Card({ k, kitchen, crs, late, onDeliver }) {
  return (
    <div className={'kc' + (late ? ' fl' : '') + (k.vip_name ? ' vipk' : '')} data-kot={k.kot_no}>
      {k.vip_name && <div className="vip vtop">★ VIP · {k.vip_name}</div>}
      <div className="kh">
        <span className={'sn' + ((k.barker || 'A') === 'A' ? '' : ' sb')}>{k.kot_no}</span>
        <span className="tm" data-at={new Date(k.fired_at || k.created_at).getTime()} />
      </div>
      <div className="km">
        <span className="tcv">{tc(k.table_number, k.cover_no)}</span>
        <span className="dvk">{kitchen}</span>
        {crs && <span className="crs" title={k.course}>{crs}</span>}
        {k.is_remake && <span className="bdg">REMAKE</span>}
        {k.print_status === 'failed' && <span className="bdg">SLIP NOT PRINTED</span>}
      </div>
      {k.guest_allergy && <div className="alg">Allergy · all dishes: {k.guest_allergy}</div>}
      {k.guest_note && <div className="gn">Guest note: {k.guest_note}</div>}
      <div className="its">
        {(k.items || []).map((it, i) => (
          <div key={i} className="it1">
            <div className="nm">{it.qty > 1 ? `${it.qty} × ` : ''}{it.name}</div>
            {splitNote(it.note).length > 0 && <div className="nt">{splitNote(it.note).join(' · ')}</div>}
            {it.allergy && <div className="ia">Allergy: {it.allergy}</div>}
          </div>
        ))}
      </div>
      <div className="ka"><button className="dlv" onClick={() => onDeliver(k)}>Delivered</button></div>
    </div>
  )
})

// Delivered by mistake: a second tap, so a stray tap does not reopen a KOT
function BackToOpen({ busy, onBack }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => { if (!armed) return undefined; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t) }, [armed])
  return armed
    ? <button className="rp sure" disabled={busy} onClick={() => { setArmed(false); onBack() }}>Reopen?</button>
    : <button className="rp" disabled={busy} onClick={() => setArmed(true)}>Back to open</button>
}

function Toast({ toast, onClose }) {
  const ref = useRef(onClose)
  useEffect(() => { ref.current = onClose })
  useEffect(() => { const t = setTimeout(() => ref.current(), toast.err ? 4000 : 2500); return () => clearTimeout(t) }, [toast])
  return <div className={'toast' + (toast.err ? ' err' : '')} onClick={onClose}>{toast.text}</div>
}

/* Smart Serve Maestro - Host screen: which table and which cover is vacant (view only).

   For the host at the entrance, on a tablet, a phone or a laptop (signed in at /supervisor
   with a login of role screen_host, made in Event set-up › Big screens). Every table with
   each of its covers: green is vacant, grey is occupied. The host picks how many guests are
   waiting and only the tables with that many vacant covers stay.

   Where it comes from: a cover is taken from the moment the captain marks it seated or
   orders the first dish for it, and vacant again when the captain taps Guest left (or All
   guests left for the table). Nothing on this screen changes anything. */
import { useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import logo from '../assets/janus_logo.jpg'
import './maestro.css'
import { useLive, useNow, clockText, tableCovers, coverLabel, isExtraCover, changedCovers, onlyCovers, putCovers } from './msData'

const CCOLS = 'table_number,cover_no,seated_at'
const ICOLS = 'id,table_number,cover_no,state,served_at'
const PARTY = [1, 2, 3, 4, 5, 6, 7, 8]
const at = r => r.table_number + ':' + r.cover_no

export default function HostScreen({ eventData }) {
  const ev = eventData
  const now = useNow(1000)
  const [show, setShow] = useState('all')   // all | empty (whole table vacant)
  const [party, setParty] = useState(0)     // guests waiting: only tables with that many vacant covers

  // Open dishes count too: an order taken while the seat itself could not be saved (weak Wi-Fi)
  // still shows the cover as taken. Delivered dishes do not: they stay after the guest has left.
  const seats = () => supabase.from('ms_covers').select(CCOLS).eq('event_id', ev.id)
  const open = () => supabase.from('ms_items').select(ICOLS).eq('event_id', ev.id).in('state', ['held', 'fired']).is('served_at', null)
  const q = useLive(async (changed, prev) => {
    const cov = prev && changedCovers(changed, ev.id)
    if (cov) {
      const no = Promise.resolve(null)
      const [covers, items, evr] = await Promise.all([
        cov.c ? onlyCovers(seats(), cov.c) : no,
        cov.i ? onlyCovers(open(), cov.i) : no,
        changed.has('p:event') ? supabase.from('events').select('*').eq('id', ev.id).maybeSingle() : no,
      ])
      for (const r of [covers, items, evr]) if (r?.error) throw r.error
      return {
        ev: evr?.data || prev.ev,
        covers: covers ? putCovers(prev.covers, cov.c, covers.data) : prev.covers,
        items: items ? putCovers(prev.items, cov.i, items.data) : prev.items,
      }
    }
    const [evr, covers, items] = await Promise.all([
      supabase.from('events').select('*').eq('id', ev.id).maybeSingle(), seats(), open(),
    ])
    for (const r of [covers, items]) if (r.error) throw r.error
    return { ev: evr.data || ev, covers: covers.data || [], items: items.data || [] }
  }, { eventId: ev.id, tables: ['ms_covers', 'ms_items'], intervalMs: 3000, minGapMs: 1000,
    laptop: { keys: [`c:${ev.id}:*`, 'p:event'], gapMs: 200, safetyMs: 45000 } })

  const d = q.data
  const E = d?.ev || ev
  const tables = useMemo(() => {
    if (!d) return []
    const taken = new Set([...d.covers.filter(c => c.seated_at), ...d.items].map(at))
    const n = Math.max(1, Number(E.number_of_tables) || 0)
    return Array.from({ length: n }, (_, i) => {
      const t = i + 1
      // a cover outside the table's chairs (an earlier, larger table) only counts while it is taken
      const used = [...taken].filter(k => k.startsWith(t + ':')).map(k => Number(k.split(':')[1]))
      const covers = tableCovers(E, t, used).map(c => ({ c, free: !taken.has(t + ':' + c), extra: isExtraCover(c) }))
      // 1A, 2A are chairs added when a table needs them: never counted as vacant
      const free = covers.filter(x => x.free && !x.extra).length
      return { t, covers, free, used: covers.filter(x => !x.free).length }
    })
  }, [d, E])

  const taken = tables.reduce((a, x) => a + x.used, 0)
  const free = tables.reduce((a, x) => a + x.free, 0)
  const empty = tables.filter(x => !x.used).length
  const full = tables.filter(x => !x.free).length
  const shown = tables.filter(x => (show === 'all' || !x.used) && x.free >= party)

  return (
    <div className="ms host">
      <div className="appbar">
        <div className="lft">
          <div className="brandmk"><div className="lt"><img src={logo} alt="" /></div><div className="wm"><small>Smart Serve</small><b>Maestro</b></div></div>
          <div className="brandsep" />
          <div><div className="t">Host · {E.name}</div><div className="s">Vacant tables and covers</div></div>
        </div>
        <div className="r">
          {!q.online && <span className="pill" style={{ background: 'var(--red)' }}>Offline · may be old</span>}
          <span className="pill">{clockText(new Date(now))}</span>
        </div>
      </div>
      {!d ? <div className="empty">{q.error ? 'No connection to the event laptop. Trying again…' : 'Loading the tables…'}</div> : (
        <>
          <div className="hsum">
            <div><span>Tables</span><b data-host="tables">{empty}</b> vacant<b className="m" data-host="part">{tables.length - empty - full}</b> partly occupied<b className="o" data-host="full">{full}</b> full</div>
            <div><span>Covers</span><b data-host="covers">{free}</b> vacant<b className="o" data-host="taken">{taken}</b> occupied</div>
          </div>
          <div className="hflt">
            <div className="hseg">
              <button className={show === 'all' ? 'a' : ''} onClick={() => setShow('all')}>All tables</button>
              <button className={show === 'empty' ? 'a' : ''} onClick={() => setShow('empty')}>Fully vacant</button>
            </div>
            <div className="hpty">
              <span>Guests</span>
              {PARTY.map(n => (
                <button key={n} className={party === n ? 'a' : ''} aria-pressed={party === n} onClick={() => setParty(p => (p === n ? 0 : n))}>{n}{n === 8 ? '+' : ''}</button>
              ))}
            </div>
          </div>
          <div className="hgrid">
            {shown.map(x => {
              const all = !x.used
              return (
                <div key={x.t} className={'ht ' + (all ? 'all' : x.free ? 'some' : 'full')} data-table={x.t} data-free={x.free}>
                  <div className="hh"><b>T{x.t}</b><span>{all ? 'Vacant' : x.free ? `${x.free} vacant` : 'Full'}</span></div>
                  <div className="hc">{x.covers.map(({ c, free: f, extra }) => <i key={c} className={f ? (extra ? 'x' : 'f') : ''}>{coverLabel(c)}</i>)}</div>
                </div>
              )
            })}
            {!shown.length && <div className="empty">{party ? `No table has ${party} vacant cover${party === 1 ? '' : 's'}${show === 'empty' ? ' and is fully vacant' : ''} right now.` : 'No table is fully vacant right now.'}</div>}
          </div>
          <div className="hkey"><i className="f">C1</i> vacant <i>C1</i> occupied <i className="x">1A</i> extra chair, not in use</div>
        </>
      )}
    </div>
  )
}

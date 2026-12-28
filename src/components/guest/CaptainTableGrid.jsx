import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import janusLogo from '../../assets/janus_logo.jpg'
import LaptopOffer from './LaptopOffer'
import { ownTables, tablesText } from '../../lib/captainTables'

/* The captain's home screen: pick a table, then the menu opens.

   This used to be the last step - build a cart, then say which table it was
   for - and it put the bad news in the worst possible place. With one order
   per table allowed, a captain would take a full order at a table that was
   already blocked and only find out at the moment of sending. The guest had
   already spoken; the captain had to go back and explain.

   Asking first moves the refusal to before anyone has said anything.

   Three states, because two was not enough to be useful:
     GREEN   nothing outstanding, order freely
     BLUE    something is live but the table is under its limit
     RED     at the limit, ordering blocked until something is delivered

   The middle one was amber until it turned out that amber and red read the
   same at arm's length across forty tiles. Blue cannot be mistaken for
   either, and it already means "on its way" everywhere else in this app.

   With the limit set to 1, blue never appears - that is correct, not a
   gap. It earns its place the moment the limit is 2 or more, where "one
   order out, room for another" is a real and common state.

   Red is not a locked door. The menu still opens, because a guest at a red
   table still asks what the dessert is, and a captain who can only say
   "I cannot look" is worse than useless. Only placing is blocked, and the
   cart is kept so it can go the moment the table frees up.

   Held carts belong to the TABLE, not to this tablet. Whoever walks past
   next sees what was already taken down, and by whom. That is the whole
   point: the guest says "we already gave our order" to whichever captain is
   nearest, and being told "that was someone else's tablet" is exactly the
   answer that makes them give up on the app.

   v2.29: a captain with tables of their own (Control > Captains) sees only
   those here, big, with no scrolling. "All tables" shows the rest when a
   colleague needs help; the next time this screen opens it is back to their
   own. The number box and Track work for every table, as before. A captain
   without own tables sees the whole grid, as before. */

const POLL_MS = 5000

export default function CaptainTableGrid({ eventData, captain, heldCarts, onPick, onSwitchCaptain, onTrack }) {
  const [counts, setCounts] = useState({})
  const [loading, setLoading] = useState(true)
  const [typed, setTyped] = useState('')
  const [err, setErr] = useState('')

  const total = eventData?.number_of_tables || 0
  // ss-multi-kitchen. A multi-kitchen table takes many orders - one per
  // group of chairs - so there is no "at limit" there and no red tile.
  // The admin links each captain to one table; a linked captain sees only
  // that table here. An unlinked one still gets the whole grid, so service
  // never stops because a link was missed.
  const multi = !!eventData?.multi_kitchen
  const linked = multi && captain?.table_number != null && captain.table_number !== ''
    ? Number(captain.table_number) : null
  const limit = multi ? 0 : (eventData?.max_orders_per_table || 0)
  const own = multi ? [] : ownTables(captain, total)
  const [showAll, setShowAll] = useState(false)
  const onlyOwn = own.length > 0 && !showAll

  useEffect(() => {
    load()
    // Another captain can fill a table while this one is looking at it, so
    // the grid has to keep moving rather than being a snapshot.
    const t = setInterval(load, POLL_MS)
    return () => clearInterval(t)
  }, [eventData?.id])

  async function load() {
    if (!eventData?.id) { setLoading(false); return }
    try {
      const { data, error } = await supabase.from('orders')
        .select('id, tables(table_number)')
        .eq('event_id', eventData.id)
        .in('status', ['pending', 'placed', 'in_progress'])
      if (error || !data) { setLoading(false); return }   // no answer: keep the colours, do not turn every table green
      const m = {}
      ;(data || []).forEach(o => {
        const n = o.tables?.table_number
        if (n != null) m[n] = (m[n] || 0) + 1
      })
      setCounts(m)
    } catch (e) { /* the next poll covers it */ }
    setLoading(false)
  }

  function stateOf(n) {
    const live = counts[n] || 0
    if (limit > 0 && live >= limit) return 'red'
    if (live > 0) return 'busy'
    return 'green'
  }

  /* ss-busy-blue-74. The middle state was amber, which on a grid of forty
     tiles sat too close to the red one - at arm's length on a tablet, under
     hall lighting, "something is out" and "you cannot order" read the same.
     Blue is unmistakably neither, and it is already this app's colour for
     an order on its way. */
  const TONE = {
    green: { bg:'#F0FDF4', border:'#16A34A', fg:'#15803D' },
    busy:  { bg:'#EFF6FF', border:'#2563EB', fg:'#1D4ED8' },
    red:   { bg:'#FEF2F2', border:'#DC2626', fg:'#B91C1C' },
  }

  // ss-multi-kitchen: two captains can share a table there, each ordering
  // for their own chairs, so a held cart is only ever picked up by the
  // captain who wrote it. The badge follows the same rule.
  function heldFor(n) {
    const h = heldCarts?.[n]
    if (!h) return null
    if (h.captain && captain?.name && h.captain !== captain.name) return null
    return h
  }

  function pick(n) {
    setErr('')
    onPick(n, stateOf(n), counts[n] || 0)
  }

  function goTyped() {
    const n = parseInt(typed, 10)
    if (!n || n < 1 || (total && n > total)) {
      setErr(total ? 'This event has tables 1 to ' + total + '.' : 'Enter a table number.')
      return
    }
    setTyped('')
    pick(n)
  }

  const nums = onlyOwn ? own : Array.from({ length: total }, (_, i) => i + 1)
  // Own tables fill the screen instead of sitting small in a corner
  const big = onlyOwn && own.length <= 12
  const cols = !big ? null : own.length <= 3 ? own.length : own.length === 4 ? 2 : own.length <= 9 ? 3 : 4
  const words = (st, live) => !live ? 'Free' : st === 'red' ? 'At limit · ' + live + ' live' : live + (live === 1 ? ' order' : ' orders') + ' in progress'

  return (
    <div style={{ minHeight:'100vh', background:'linear-gradient(160deg,#1A0A0A,#2D1010)',
      display:'flex', flexDirection:'column', fontFamily:'Manrope, sans-serif' }}>

      <div style={{ display:'flex', alignItems:'center', gap:12, padding:'12px 16px',
        flexShrink:0, borderBottom:'1px solid rgba(255,255,255,0.1)' }}>
        <img src={janusLogo} alt="" style={{ width:42, height:42, borderRadius:10,
          objectFit:'contain', background:'rgba(232,137,12,0.12)' }} />
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ color:'#fff', fontSize:17, fontWeight:900 }}>{linked != null || (onlyOwn && own.length === 1) ? 'Your table' : onlyOwn ? 'Your tables' : 'Which table?'}</div>
          <div style={{ color:'rgba(255,255,255,0.5)', fontSize:12, fontWeight:600,
            overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
            {eventData?.name || ''}
          </div>
        </div>

        <button onClick={onTrack}
          style={{ flexShrink:0, background:'#16A34A', color:'#fff', border:'none',
            borderRadius:999, padding:'10px 18px', fontSize:14, fontWeight:800,
            cursor:'pointer' }}>📦 Track</button>

        <div style={{ flexShrink:0, textAlign:'center' }}>
          <div style={{ color:'rgba(255,255,255,0.45)', fontSize:10, fontWeight:700,
            letterSpacing:'0.5px' }}>CAPTAIN</div>
          <div style={{ color:'#fff', fontSize:15, fontWeight:900, maxWidth:100,
            overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
            {captain?.name}
          </div>
          <button onClick={onSwitchCaptain}
            style={{ background:'rgba(255,255,255,0.12)', border:'1px solid rgba(255,255,255,0.25)',
              color:'rgba(255,255,255,0.75)', borderRadius:999, padding:'2px 10px',
              fontSize:10, fontWeight:700, cursor:'pointer', marginTop:2 }}>Switch</button>
        </div>
      </div>

      <LaptopOffer variant="row" />

      {/* ss-multi-kitchen: a linked captain has exactly one table, so the
          legend and the table-number box have nothing to do. */}
      {linked == null && (
      <div style={{ display:'flex', alignItems:'center', gap:14, padding:'10px 16px',
        flexShrink:0, flexWrap:'wrap' }}>
        {(multi ? [['green','Free'],['busy','In progress']] : [['green','Free'],['busy','In progress'],['red','At limit']]).map(([k,label]) => (
          <span key={k} style={{ display:'flex', alignItems:'center', gap:6,
            fontSize:12, color:'rgba(255,255,255,0.65)', fontWeight:700 }}>
            <span style={{ width:13, height:13, borderRadius:4,
              background:TONE[k].border }} />
            {label}
          </span>
        ))}
        <span style={{ display:'flex', alignItems:'center', gap:6,
          fontSize:12, color:'rgba(255,255,255,0.65)', fontWeight:700 }}>
          <span style={{ width:15, height:15, borderRadius:999, background:'#1A0A0A',
            border:'2px solid #E8890C' }} />
          Items waiting
        </span>

        <span style={{ flex:1 }} />

        {/* Typing beats hunting past about thirty tables. Same box the Track
            screen uses, so it is the same habit in both places. */}
        <input value={typed} inputMode="numeric" placeholder="Table no."
          onChange={e => { setTyped(e.target.value.replace(/\D/g,'').slice(0,3)); setErr('') }}
          onKeyDown={e => { if (e.key === 'Enter') goTyped() }}
          style={{ flexShrink:0, width:96, borderRadius:9, padding:'9px 8px',
            border:'1.5px solid rgba(255,255,255,0.25)', background:'rgba(255,255,255,0.08)',
            color:'#fff', fontSize:14, fontWeight:900, textAlign:'center',
            fontFamily:'Manrope, sans-serif', outline:'none', boxSizing:'border-box' }} />
        <button onClick={goTyped} disabled={!typed}
          style={{ flexShrink:0, borderRadius:9, padding:'9px 18px', fontSize:14,
            fontWeight:900, border:'none',
            background: typed ? '#E8890C' : 'rgba(255,255,255,0.12)',
            color: typed ? '#fff' : 'rgba(255,255,255,0.4)',
            cursor: typed ? 'pointer' : 'not-allowed' }}>Go</button>
      </div>
      )}

      {own.length > 0 && (
        <div style={{ display:'flex', gap:8, padding:'0 16px 10px', flexShrink:0 }}>
          {[[false, (own.length === 1 ? 'My table · ' : 'My tables · ') + tablesText(own)], [true, 'All tables']].map(([all, label]) => (
            <button key={label} onClick={() => setShowAll(all)} aria-pressed={showAll === all}
              style={{ flex: all ? '0 0 auto' : '1 1 0', minWidth:0, borderRadius:10, padding:'10px 16px', fontSize:14, fontWeight:900,
                fontFamily:'Manrope, sans-serif', cursor:'pointer', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap',
                border:'1.5px solid ' + (showAll === all ? '#E8890C' : 'rgba(255,255,255,0.25)'),
                background: showAll === all ? '#E8890C' : 'transparent',
                color: showAll === all ? '#fff' : 'rgba(255,255,255,0.75)' }}>{label}</button>
          ))}
        </div>
      )}

      {multi && linked == null && (
        <div style={{ margin:'0 16px 10px', background:'rgba(245,158,11,0.16)',
          border:'1.5px solid rgba(245,158,11,0.55)', borderRadius:12, padding:'11px 14px',
          fontSize:14, color:'#FCD34D', fontWeight:800, display:'flex', alignItems:'center', gap:10 }}>
          <span style={{ fontSize:18 }}>{'⚠️'}</span>
          You are not linked to a table yet {'—'} ask the admin. You can still pick a table below.
        </div>
      )}

      {err && (
        <div style={{ margin:'0 16px 8px', background:'rgba(220,38,38,0.18)',
          border:'1px solid rgba(220,38,38,0.4)', borderRadius:10, padding:'9px 13px',
          fontSize:13, color:'#FCA5A5', fontWeight:700 }}>{err}</div>
      )}

      {/* The extra bottom padding clears the floating chat pill, so the last
          row of tables can still be tapped rather than sitting under it. */}
      <div style={{ flex:1, overflowY:'auto', padding:'4px 16px 84px' }}>
        {linked != null ? (
          (() => {
            const live = counts[linked] || 0
            const held = heldFor(linked)
            const tone = TONE[live > 0 ? 'busy' : 'green']
            return (
              <div style={{ display:'flex', flexDirection:'column', alignItems:'center',
                justifyContent:'center', gap:16, padding:'clamp(28px, 9vh, 110px) 0 10px',
                boxSizing:'border-box' }}>
                <button onClick={() => pick(linked)}
                  style={{ position:'relative', width:260, maxWidth:'100%', padding:'26px 10px 22px',
                    borderRadius:24, border:'3px solid ' + tone.border, background:tone.bg,
                    color:tone.fg, cursor:'pointer', fontFamily:'Manrope, sans-serif',
                    display:'flex', flexDirection:'column', alignItems:'center', gap:4,
                    boxShadow:'0 12px 40px rgba(0,0,0,0.35)' }}>
                  <span style={{ fontSize:13, fontWeight:900, letterSpacing:'1.5px', opacity:0.8 }}>TABLE</span>
                  <span style={{ fontSize:84, fontWeight:900, lineHeight:1 }}>{linked}</span>
                  <span style={{ fontSize:13, fontWeight:800, opacity:0.9, minHeight:18 }}>
                    {live > 0 ? live + (live === 1 ? ' order' : ' orders') + ' in progress' : 'No order in progress'}
                  </span>
                  {held?.count > 0 && (
                    <span style={{ position:'absolute', top:-12, right:-12, background:'#1A0A0A',
                      color:'#E8890C', borderRadius:999, minWidth:34, height:34, fontSize:15,
                      fontWeight:900, display:'flex', alignItems:'center', justifyContent:'center',
                      padding:'0 8px', border:'3px solid ' + tone.border }}>{held.count}</span>
                  )}
                  <span style={{ marginTop:12, background:'#E8890C', color:'#fff', borderRadius:12,
                    padding:'11px 26px', fontSize:16, fontWeight:900 }}>
                    {held?.count > 0 ? 'Open menu · ' + held.count + ' in cart' : 'Open menu →'}
                  </span>
                </button>
                <div style={{ color:'rgba(255,255,255,0.6)', fontSize:13, fontWeight:700,
                  display:'flex', alignItems:'center', gap:7 }}>
                  {'\u{1F512}'} Your table is set by the admin
                </div>
              </div>
            )
          })()
        ) : loading ? (
          <div style={{ textAlign:'center', padding:50, color:'rgba(255,255,255,0.5)' }}>Loading…</div>
        ) : total === 0 ? (
          <div style={{ textAlign:'center', padding:'40px 20px', color:'rgba(255,255,255,0.6)',
            fontSize:14, lineHeight:1.7 }}>
            No table count is set for this event.<br />
            Ask the supervisor to set it under Control › Tables,<br />
            or type a table number above.
          </div>
        ) : (
          <div data-testid="table-grid" style={big
            ? { display:'grid', gridTemplateColumns:'repeat(' + cols + ', minmax(0, 1fr))', gap:14, paddingTop:10,
                maxWidth: cols * 300, margin:'0 auto' }
            : { display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(76px, 1fr))', gap:9, paddingTop: own.length ? 8 : 0 }}>
            {nums.map(n => {
              const st = stateOf(n)
              const tone = TONE[st]
              const live = counts[n] || 0
              const held = multi ? heldFor(n) : heldCarts?.[n]
              return (
                <button key={n} onClick={() => pick(n)}
                  style={{ position:'relative', padding:'14px 4px', borderRadius:13,
                    border:'2.5px solid ' + tone.border, background:tone.bg,
                    color:tone.fg, fontSize:22, fontWeight:900, cursor:'pointer',
                    display:'flex', flexDirection:'column', alignItems:'center', gap:2,
                    fontFamily:'Manrope, sans-serif',
                    ...(big ? { borderRadius:20, minHeight:'clamp(120px, 20vh, 190px)', justifyContent:'center', gap:6,
                      fontSize:'clamp(44px, 9vw, 72px)', lineHeight:1 } : null) }}>
                  {n}
                  {big ? (
                    <span style={{ fontSize:13, fontWeight:800, lineHeight:1.25, textAlign:'center' }}>{words(st, live)}</span>
                  ) : live > 0 && (
                    <span style={{ fontSize:9, fontWeight:800, opacity:0.9 }}>
                      {live} live
                    </span>
                  )}
                  {/* A cart waiting for this table, wherever it was written.
                      It belongs to the table now, not to a tablet - so this
                      badge is the same on every captain's screen, and the name
                      under it says who took it down. */}
                  {held?.count > 0 && (
                    <>
                      <span style={{ position:'absolute', top:-7, right:-7, background:'#1A0A0A',
                        color:'#E8890C', borderRadius:999, minWidth: big ? 32 : 21, height: big ? 32 : 21,
                        fontSize: big ? 15 : 11, fontWeight:900, display:'flex', alignItems:'center',
                        justifyContent:'center', padding:'0 5px',
                        border:'2px solid ' + tone.border }}>{held.count}</span>
                      <span style={{ fontSize: big ? 12 : 8, fontWeight:800, opacity:0.85, lineHeight:1.25,
                        maxWidth: big ? '92%' : 66, overflow:'hidden', textOverflow:'ellipsis',
                        whiteSpace:'nowrap' }}>
                        {held.captain ? 'by ' + held.captain : 'in cart'}
                      </span>
                    </>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

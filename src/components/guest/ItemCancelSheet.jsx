import { useState, useEffect, useRef } from 'react'
import { loadOrderLines, lineState, cancelItems, blockedText } from '../../lib/itemCancel'
import { Loc, Bi } from '../MenuLang'
import { useLocal } from '../menuLangCtx'

/* "Which dishes?" - cancel some dishes of an order, or all of them.
   Used by the guest's Track screen (mode 'guest') and the captain's My Orders
   (mode 'captain'). The rules are the server's (db/2026-12-01_item_cancel.sql);
   the screen only shows them:
     guest   - any dish not yet served; one a waiter is already carrying can
               still be cancelled, and the guest is told it may arrive anyway
     captain - the captain's own orders, dishes no waiter has yet

   Tapping a dish selects all of it; − / + picks how many (2 of 3 naan).
   Picking every dish cancels the whole order, exactly as Cancel Order did.
   Before the database is updated, or at an event with its own cancel
   (Maestro, multi-kitchen), onWhole() hands back to the whole-order confirm. */

const RED = '#DC2626'

function Stepper({ n, max, onChange }) {
  const btn = on => ({ width:38, height:38, borderRadius:10, border:'1.5px solid ' + (on ? '#FCA5A5' : '#E5E7EB'),
    background:'#fff', color: on ? RED : '#C4C4C4', fontSize:20, fontWeight:900, cursor: on ? 'pointer' : 'default',
    display:'flex', alignItems:'center', justifyContent:'center', padding:0, flexShrink:0 })
  return (
    <div onClick={e => e.stopPropagation()} style={{ display:'flex', alignItems:'center', gap:6, flexShrink:0 }}>
      <button type="button" aria-label="One less" data-testid="ic-minus" style={btn(n > 1)} disabled={n <= 1} onClick={() => onChange(n - 1)}>−</button>
      <span style={{ minWidth:50, textAlign:'center', fontSize:14, fontWeight:900, color:'#1A0A0A', fontVariantNumeric:'tabular-nums' }}>
        {n} <span style={{ color:'#999', fontWeight:700 }}>of {max}</span>
      </span>
      <button type="button" aria-label="One more" data-testid="ic-plus" style={btn(n < max)} disabled={n >= max} onClick={() => onChange(n + 1)}>+</button>
    </div>
  )
}

export default function ItemCancelSheet({ order, mode = 'guest', captain, tableNumber, onClose, onDone, onWhole }) {
  const L = useLocal()
  const isCaptain = mode === 'captain'
  const [info, setInfo] = useState(null)        // ss_order_lines answer
  const [loadErr, setLoadErr] = useState(false)
  const [picks, setPicks] = useState({})        // line id -> how many to cancel
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const load = keep => loadOrderLines(order.id).then(r => show(r, keep))
  function show(r, keep) {
    if (!alive.current) return
    if (r.missing || r.not_here) { onWhole && onWhole(); return }
    if (r.error || !r.ok) { setLoadErr(true); return }
    setLoadErr(false)
    setInfo(r)
    // after a refusal: keep what is still possible, as it was picked
    setPicks(prev => {
      if (!keep) return {}
      const next = {}
      for (const l of r.lines) {
        const st = lineState(l, r, mode, captain?.id)
        if (prev[l.id] && st.ok) next[l.id] = Math.min(prev[l.id], l.qty)
      }
      return next
    })
  }
  useEffect(() => { loadOrderLines(order.id).then(r => show(r, false)) }, [order.id])  // eslint-disable-line react-hooks/exhaustive-deps

  const lines = info?.lines || []
  const rows = lines.map(l => ({ l, st: lineState(l, info, mode, captain?.id) }))
  const open = rows.filter(r => r.l.qty > 0)
  const can = open.filter(r => r.st.ok)
  const liveTotal = open.reduce((n, r) => n + r.l.qty, 0)
  const picked = Object.entries(picks).filter(([, n]) => n > 0)
  const pickedTotal = picked.reduce((n, [, q]) => n + q, 0)
  const whole = pickedTotal > 0 && pickedTotal === liveTotal
  const allPicked = can.length > 0 && can.every(r => picks[r.l.id] === r.l.qty)
  const onWayPicked = rows.some(r => picks[r.l.id] > 0 && r.st.onWay)

  const toggle = l => setPicks(p => ({ ...p, [l.id]: p[l.id] ? 0 : l.qty }))
  const setN = (l, n) => setPicks(p => ({ ...p, [l.id]: Math.max(1, Math.min(l.qty, n)) }))
  const pickAll = () => setPicks(allPicked ? {} : Object.fromEntries(can.map(r => [r.l.id, r.l.qty])))

  async function submit() {
    if (!pickedTotal || busy) return
    setBusy(true); setProblem('')
    const sel = picked.map(([id, qty]) => ({ id, qty, have: lines.find(l => l.id === id)?.qty }))
    const r = await cancelItems(order.id, sel, { by: isCaptain ? 'captain' : 'guest', captainId: captain?.id })
    if (!alive.current) return
    setBusy(false)
    if (r.missing) { onWhole && onWhole(); return }
    if (r.ok) {
      const names = sel.map(p => { const l = lines.find(x => x.id === p.id); return p.qty + ' × ' + (l?.name || 'Item') })
      // anything of the order still to come (not cancelled now, not already served)
      const restComing = lines.some(l => l.qty - (picks[l.id] || 0) > 0 && l.kot_status !== 'delivered')
      onDone && onDone({ ...r, names, restComing })
      return
    }
    const why = r.reason
    if (why === 'BLOCKED') { setProblem(blockedText(r.items, mode)); load(true); return }
    if (why === 'NOT_HERE') { onWhole && onWhole(); return }
    setProblem(
      why === 'CANCELLED' ? 'This order has already been cancelled.'
      : why === 'DELIVERED' ? (isCaptain ? 'This order has already been delivered.' : 'This order has already reached your table.')
      : why === 'NOT_YOURS' ? 'This order was taken by captain ' + (r.captain || 'someone else') + '. Please ask them or the supervisor.'
      : r.network ? 'No answer from the server. Please check the list and try again.'
      : isCaptain ? 'Could not cancel. Please try again, or tell the supervisor.' : 'Could not cancel. Please try again, or ask your waiter.')
    load(true)
  }

  const reason = (st, l) => {
    if (st.why === 'SERVED') return isCaptain ? 'Delivered' : <Bi en="Delivered">Served</Bi>
    if (st.why === 'WAITER') return l.kot_waiter ? 'Waiter ' + l.kot_waiter + ' has it' : 'Waiter has it'
    if (st.why === 'NOT_YOURS') return 'Not your order'
    return <Bi en="Cancelled">Cancelled</Bi>
  }

  return (
    <div data-testid="item-cancel" style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.72)', zIndex:210,
      display:'flex', alignItems:'center', justifyContent:'center', padding:14 }} onClick={() => !busy && onClose()}>
      <div onClick={e => e.stopPropagation()} style={{ width:'100%', maxWidth:460, maxHeight:'92vh', background:'#fff',
        borderRadius:22, boxShadow:'0 24px 60px rgba(0,0,0,0.35)', display:'flex', flexDirection:'column', overflow:'hidden' }}>

        <div style={{ padding:'18px 20px 10px', borderBottom:'1px solid #F0F0F0' }}>
          <div style={{ display:'flex', alignItems:'center', gap:10 }}>
            <div style={{ fontSize:19, fontWeight:900, color:'#1A0A0A', flex:1 }}>
              Cancel dishes{tableNumber != null ? <span style={{ color:'#999', fontWeight:800 }}> · T{tableNumber}</span> : null}
            </div>
            {can.length > 1 && (
              <button type="button" data-testid="ic-all" onClick={pickAll} disabled={busy}
                style={{ background:'transparent', border:'1.5px solid ' + (allPicked ? RED : '#E5E7EB'), borderRadius:999,
                  padding:'6px 12px', fontSize:12.5, fontWeight:800, color: allPicked ? RED : '#374151', cursor:'pointer', flexShrink:0 }}>
                {allPicked ? 'Clear' : <Bi en="All">Select all</Bi>}
              </button>
            )}
          </div>
          <div style={{ fontSize:13, color:'#777', marginTop:4, lineHeight:1.45 }}>
            {isCaptain ? 'Tap the dishes the guest does not want.' : 'Tap the dishes you do not want.'}
          </div>
        </div>

        <div style={{ flex:1, overflowY:'auto', padding:'8px 12px' }}>
          {!info && !loadErr && <div style={{ textAlign:'center', padding:'34px 0', color:'#888', fontWeight:700 }}><Bi en="Please wait">Loading…</Bi></div>}
          {loadErr && (
            <div style={{ textAlign:'center', padding:'26px 10px', color:'#888', fontSize:14, lineHeight:1.6 }}>
              Could not load the dishes.<br />
              <button type="button" onClick={() => { setLoadErr(false); load(false) }} style={{ marginTop:12, background:'#1A0A0A', color:'#fff', border:'none',
                borderRadius:12, padding:'10px 22px', fontSize:14, fontWeight:800, cursor:'pointer' }}>Try again</button>
            </div>
          )}
          {info && rows.map(({ l, st }) => {
            const n = picks[l.id] || 0
            const on = n > 0
            const local = L.byName(l.name)
            if (l.qty <= 0) return (
              <div key={l.id} data-testid="ic-cut" style={{ display:'flex', alignItems:'center', gap:10, padding:'9px 8px', opacity:0.6 }}>
                <span style={{ width:26, flexShrink:0, textAlign:'center', color:RED, fontWeight:900 }}>✕</span>
                <span style={{ flex:1, minWidth:0, fontSize:14, fontWeight:700, textDecoration:'line-through', color:'#777' }}>
                  {l.name}<Loc text={local} sep=" · " />
                </span>
                <span style={{ fontSize:12, fontWeight:800, color:RED, flexShrink:0 }}><Bi en="Cancelled">Cancelled</Bi> ×{l.cancelled}</span>
              </div>
            )
            return (
              <div key={l.id} data-testid={st.ok ? 'ic-line' : 'ic-locked'} onClick={() => st.ok && !busy && toggle(l)}
                style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 8px', borderRadius:14, marginBottom:4,
                  cursor: st.ok ? 'pointer' : 'default', background: on ? '#FEF2F2' : 'transparent',
                  border:'1.5px solid ' + (on ? '#FCA5A5' : 'transparent'), opacity: st.ok ? 1 : 0.55 }}>
                <span style={{ width:26, height:26, borderRadius:8, flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center',
                  border:'2px solid ' + (on ? RED : st.ok ? '#C9C9C9' : '#E5E7EB'), background: on ? RED : '#fff',
                  color:'#fff', fontSize:15, fontWeight:900 }}>{on ? '✓' : ''}</span>
                <span style={{ flex:1, minWidth:0 }}>
                  <span style={{ display:'block', fontSize:15, fontWeight:800, color:'#1A0A0A', lineHeight:1.3 }}>
                    {l.name}
                    {l.note ? <em style={{ marginLeft:6, fontStyle:'normal', background:'#0F172A', color:'#fff', borderRadius:4, padding:'0 6px', fontSize:11.5, fontWeight:800 }}>{l.note}</em> : null}
                  </span>
                  <Loc text={local} block style={{ fontSize:13, color:'#7A4A00', fontWeight:700 }} />
                  {(() => {
                    const tags = []
                    if (!st.ok) tags.push(<span key="r" style={{ color:'#6B7280' }}>{reason(st, l)}</span>)
                    else if (st.onWay && !isCaptain) tags.push(<span key="w" style={{ color:'#2563EB' }}><Bi en="Waiter On The Way">Waiter on the way</Bi></span>)
                    if (l.cancelled > 0) tags.push(<span key="c" style={{ color:RED }}>{l.cancelled} cancelled</span>)
                    return tags.length > 0 && (
                      <span style={{ display:'block', fontSize:11.5, fontWeight:800, marginTop:2 }}>
                        {tags.map((t, i) => <span key={i}>{i ? ' · ' : ''}{t}</span>)}
                      </span>
                    )
                  })()}
                </span>
                {on && l.qty > 1
                  ? <Stepper n={n} max={l.qty} onChange={v => setN(l, v)} />
                  : <span style={{ fontSize:15, fontWeight:900, color:'#888', flexShrink:0 }}>×{l.qty}</span>}
              </div>
            )
          })}
          {info && open.length > 0 && can.length === 0 && (
            <div style={{ margin:'8px 4px', background:'#FFF7ED', border:'1px solid #FED7AA', borderRadius:12, padding:'10px 12px',
              fontSize:13, color:'#9A3412', fontWeight:700, lineHeight:1.5 }}>
              {isCaptain ? 'Nothing here can be cancelled from this tablet now. Please tell the supervisor.' : 'Nothing here can be cancelled now. Please ask your waiter.'}
            </div>
          )}
        </div>

        <div style={{ padding:'10px 16px 16px', borderTop:'1px solid #F0F0F0' }}>
          {problem && (
            <div data-testid="ic-problem" style={{ background:'#FEF2F2', border:'1px solid #FECACA', borderRadius:12, padding:'9px 12px',
              fontSize:13, color:'#B91C1C', fontWeight:700, lineHeight:1.5, marginBottom:10 }}>{problem}</div>
          )}
          {onWayPicked && !isCaptain && (
            <div data-testid="ic-onway" style={{ fontSize:13, color:'#555', lineHeight:1.5, marginBottom:10, textAlign:'center' }}>
              🏃 Waiter is already on the way. If it still reaches you, please ignore it.
            </div>
          )}
          <div style={{ display:'flex', gap:10 }}>
            <button type="button" onClick={onClose} disabled={busy}
              style={{ flex:1, background:'#F3F4F6', color:'#374151', border:'none', borderRadius:14, padding:'15px 10px',
                fontSize:15, fontWeight:800, cursor:'pointer' }}>
              Keep
            </button>
            <button type="button" data-testid="ic-go" onClick={submit} disabled={!pickedTotal || busy}
              style={{ flex:2, background: busy ? '#999' : pickedTotal ? RED : '#F3B4B4', color:'#fff', border:'none', borderRadius:14,
                padding:'15px 10px', fontSize:15, fontWeight:900, cursor: !pickedTotal ? 'not-allowed' : busy ? 'wait' : 'pointer' }}>
              {busy ? <Bi en="Please wait">Please wait…</Bi>
                : !pickedTotal ? 'Choose dishes to cancel'
                : <Bi en="Cancel" stack>{whole ? '✕ Cancel whole order' : '✕ Cancel ' + pickedTotal + (pickedTotal === 1 ? ' dish' : ' dishes')}</Bi>}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

import { supabase } from './supabase'

/* Cancelling some dishes of an order, not only the whole order
   (Guest Self-Service and Captain Service; db/2026-12-01_item_cancel.sql).

   A dish line keeps what is still coming in quantity and what was cancelled
   in cancelled_qty, so everything that adds up quantity (the desk, slips,
   reports) counts only what is still coming. A line cancelled in full stays
   with quantity 0 and is shown struck through.

   Before that SQL is run the two functions below answer { missing: true }
   and the screens fall back to cancelling the whole order, as before. */

const SEND_TIMEOUT_MS = 10000

function timeoutSignal(ms) {
  try { if (AbortSignal.timeout) return AbortSignal.timeout(ms) } catch { /* older browser */ }
  const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal
}

// ---------------------------------------------------------------- dish lines

// Still coming. (A line without a quantity has always meant one.)
export const liveQty = oi => (oi?.quantity == null ? 1 : Math.max(0, Number(oi.quantity) || 0))
// Cancelled from this line
export const cutQty = oi => Math.max(0, Number(oi?.cancelled_qty) || 0)
// What was ordered
export const orderedQty = oi => liveQty(oi) + cutQty(oi)

const nameOf = oi => oi?.menu_items?.name || oi?.name || 'Item'

/* The lines of an order for a card or a slip.
   live: [{ ...line, quantity }]  still coming (quantity > 0)
   cut:  [{ ...line, quantity }]  cancelled dishes (quantity = how many were cancelled)
   An order that was cancelled as a whole shows what was ordered as live (its
   card already says Cancelled), so nothing looks struck through twice. */
export function splitLines(items, orderStatus) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean)
  if (orderStatus === 'cancelled') {
    return { live: list.map(oi => ({ ...oi, quantity: orderedQty(oi) })).filter(oi => oi.quantity > 0), cut: [] }
  }
  return {
    live: list.filter(oi => liveQty(oi) > 0).map(oi => ({ ...oi, quantity: liveQty(oi) })),
    cut: list.filter(oi => cutQty(oi) > 0).map(oi => ({ ...oi, quantity: cutQty(oi) })),
  }
}

// Only what is still coming (slips, counts, reorder)
export const liveLines = items => splitLines(items).live
export const liveCount = items => liveLines(items).reduce((n, oi) => n + oi.quantity, 0)

// Same dish order everywhere (the database gives no order for one order's dishes)
export const byDish = (a, b) => String(nameOf(a)).localeCompare(String(nameOf(b)))

// ---------------------------------------------------------------- server

const missing = e => !!e && (e.code === 'PGRST202' || e.code === '42883' ||
  (/ss_order_lines|ss_cancel_items/.test(e.message || '') && /could not find|does not exist|schema cache/i.test(e.message || '')))

/* The dishes of an order with their KOTs:
   { ok, status, captain_id, has_waiter, not_here, lines: [{ id, name, qty, cancelled, note,
     kot_id, kot_no, kot_status, kot_waiter, kot_has_waiter }] }
   | { missing: true } (SQL not run yet) | { error } */
export async function loadOrderLines(orderId) {
  try {
    const { data, error } = await supabase.rpc('ss_order_lines', { p_order_id: orderId }).abortSignal(timeoutSignal(SEND_TIMEOUT_MS))
    if (error) return missing(error) ? { missing: true } : { error }
    if (!data || typeof data !== 'object') return { error: { message: 'no answer' } }
    const lines = (Array.isArray(data.lines) ? data.lines : []).slice().sort(byDish)
    return { ...data, lines }
  } catch (e) {
    return { error: e }
  }
}

/* Who may cancel a line, and if not, why.
   guest:   any dish whose KOT has not been delivered (a waiter may be on the way)
   captain: the captain who took the order, dishes whose KOT has no waiter yet
            (no KOTs: no waiter on the order yet)
   Answer: { ok, why: 'SERVED' | 'WAITER' | 'GONE' | 'CANCELLED' | 'NOT_YOURS' | 'CLOSED', onWay } */
export function lineState(line, order, mode, captainId) {
  const live = Number(line?.qty) || 0
  if (live <= 0) return { ok: false, why: 'CANCELLED' }
  if (!order || ['delivered', 'cancelled'].includes(order.status)) return { ok: false, why: 'CLOSED' }
  const hasKot = !!line.kot_id
  if (hasKot && line.kot_status === 'delivered') return { ok: false, why: 'SERVED' }
  if (hasKot && line.kot_status && line.kot_status !== 'open') return { ok: false, why: 'GONE' }
  const onWay = hasKot ? !!line.kot_has_waiter : (!!order.has_waiter || order.status === 'in_progress')
  if (mode === 'captain') {
    if (order.captain_id && captainId && order.captain_id !== captainId) return { ok: false, why: 'NOT_YOURS' }
    if (onWay) return { ok: false, why: 'WAITER', onWay }
  }
  return { ok: true, onWay }
}

/* Cancel dishes: picks = [{ id, qty, have }] (have = the quantity the screen showed).
   Safe to send again: once a dish has changed the server does nothing (CHANGED).
   Answer: { ok: true, cancelled, order_cancelled, slips } | { ok: false, reason, items? }
           | { missing: true } | { error, network } */
export async function cancelItems(orderId, picks, { by = 'guest', captainId = null } = {}) {
  const lines = (picks || []).filter(p => p && p.id && p.qty > 0).map(p => ({ id: p.id, qty: p.qty, have: p.have }))
  let maybeSent = false
  for (let n = 0; n < 2; n++) {
    try {
      const { data, error } = await supabase.rpc('ss_cancel_items', {
        p_order_id: orderId, p_lines: lines, p_by: by, p_captain_id: captainId || null,
      }).abortSignal(timeoutSignal(SEND_TIMEOUT_MS))
      if (!error) {
        const res = data && typeof data === 'object' ? data : { ok: false, reason: 'NO_ANSWER' }
        // The first send may have gone through with its answer lost: then this
        // second one finds the dishes already changed. Look, rather than say "changed".
        if (maybeSent && res.ok === false && res.reason === 'BLOCKED' && (res.items || []).every(i => i.why === 'CHANGED')) {
          const done = await wentThrough(orderId, lines)
          if (done) return done
        }
        return res
      }
      if (missing(error)) return { missing: true }
      if (error.code && !/^(SS503|PGRST00\d|57014|53300|40001|40P01|08\d{3})$/.test(error.code)) return { error }
    } catch (e) {
      if (n) return { error: e, network: true }
    }
    maybeSent = true
    await new Promise(r => setTimeout(r, 900))
  }
  return { error: { message: 'no answer' }, network: true }
}

// Every dish now shows exactly "what was there minus what was asked": the first send did it
async function wentThrough(orderId, lines) {
  const r = await loadOrderLines(orderId)
  if (!r || !r.ok || !Array.isArray(r.lines)) return null
  const byId = new Map(r.lines.map(l => [l.id, l]))
  const all = lines.every(p => p.have != null && byId.has(p.id) && Number(byId.get(p.id).qty) === Math.max(0, p.have - p.qty))
  return all ? { ok: true, cancelled: lines.reduce((n, p) => n + p.qty, 0), order_cancelled: r.status === 'cancelled', slips: 0 } : null
}

// A refusal in words, for the tablet
export function blockedText(items, mode) {
  const list = Array.isArray(items) ? items : []
  const names = why => list.filter(i => i.why === why).map(i => i.name)
  const join = a => a.length <= 1 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]
  const out = []
  const served = names('SERVED'), waiter = names('WAITER'), gone = names('GONE'), changed = names('CHANGED')
  if (served.length) out.push(join(served) + (served.length === 1 ? ' has' : ' have') + ' already been served.')
  if (waiter.length) {
    const w = list.find(i => i.why === 'WAITER' && i.waiter)?.waiter
    out.push((w ? 'Waiter ' + w : 'A waiter') + ' already has ' + join(waiter) + '. Please tell the supervisor.')
  }
  if (gone.length) out.push(join(gone) + (gone.length === 1 ? ' was' : ' were') + ' already cancelled.')
  if (changed.length) out.push('This order changed a moment ago (' + join(changed) + '). Please check and try again.')
  if (!out.length) out.push(mode === 'captain' ? 'Please tell the supervisor.' : 'Please ask your waiter.')
  return out.join(' ') + ' Nothing was cancelled.'
}

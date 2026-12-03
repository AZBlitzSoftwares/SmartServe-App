/* The standard event report: every number of the post-event reports made by
   hand for the last events (Surana, Sagai, Karuna...), worked out from the
   event's own data. The same code runs on the cloud and on the event laptop
   (the app reads whichever server it is on), so the report looks the same
   online and offline, and again after Upload to Cloud.

   loadReportData(supabase, eventId) reads the rows; computeReport(data, opts)
   turns them into numbers (no screen, no network: testable on its own);
   eventReportPdf.js draws the PDF.

   How things are counted (also printed at the end of the report):
   - Order received: every order placed on a tablet (guest or captain).
   - Accepted: a waiter / runner was given the order (or one of its KOTs), or
     it was delivered.
   - Delivered / Cancelled: the order's final status. Still open: neither.
   - Plates: dish quantities. Ordered = served + cancelled + still open.
     A dish cancelled on its own (v2.19) counts as cancelled, the rest of the
     order still counts.
   - Wait (order to table): from the order being placed to its KOT (or the
     order) being marked Delivered. Pick-up to table: from the waiter being
     given it to Delivered.
   - Dish wait: the same, for the KOT that carried the dish. */

const PAGE = 1000

async function all(build) {
  const out = []
  for (let from = 0; from < 200000; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1)
    if (error) throw new Error(error.message || String(error))
    out.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  return out
}

// A table the server does not have (an older laptop kit, a Maestro-only
// table): an empty list, never a failed report.
async function maybe(build) {
  try { return await all(build) } catch { return [] }
}

export async function loadReportData(supabase, eventId) {
  const { data: event, error } = await supabase.from('events').select('*').eq('id', eventId).single()
  if (error || !event) throw new Error(error?.message || 'Event not found')
  const byEvent = t => () => supabase.from(t).select('*').eq('event_id', eventId).order('id')
  const [orders, kots, categories, tables, captains, waiters, sos, feedback] = await Promise.all([
    all(byEvent('orders')), maybe(byEvent('kots')), maybe(byEvent('menu_categories')), maybe(byEvent('tables')),
    maybe(byEvent('captains')), maybe(byEvent('waiters')), maybe(byEvent('sos_requests')), maybe(byEvent('feedback')),
  ])
  const items = await all(() => supabase.from('order_items').select('*, orders!inner(event_id)')
    .eq('orders.event_id', eventId).order('id'))
  const menuItems = await maybe(() => supabase.from('menu_items').select('*, menu_categories!inner(event_id)')
    .eq('menu_categories.event_id', eventId).order('id'))
  const sosItems = await maybe(() => supabase.from('sos_request_items').select('*, sos_requests!inner(event_id)')
    .eq('sos_requests.event_id', eventId).order('id'))
  return { event, orders, items, kots, categories, menuItems, tables, captains, waiters, sos, sosItems, feedback }
}

// ------------------------------------------------------------------ helpers

const ms = t => (t ? Date.parse(t) : NaN)
const mins = (a, b) => {
  const x = ms(a)
  const y = ms(b)
  return Number.isFinite(x) && Number.isFinite(y) && y >= x ? (y - x) / 60000 : null
}
export function median(list) {
  const a = list.filter(v => v != null).sort((x, y) => x - y)
  if (!a.length) return null
  const m = Math.floor(a.length / 2)
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}
export function average(list) {
  const a = list.filter(v => v != null)
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null
}
const share = (n, d) => (d ? n / d : null)
const cleanName = s => String(s || '').replace(/\s*\[LIVE\]\s*$/i, '').trim()
const key = s => cleanName(s).toLowerCase()

function timeStats(list) {
  const a = list.filter(v => v != null)
  return {
    n: a.length,
    median: median(a),
    average: average(a),
    longest: a.length ? Math.max(...a) : null,
    quickest: a.length ? Math.min(...a) : null,
    within5: share(a.filter(v => v <= 5).length, a.length),
    within10: share(a.filter(v => v <= 10).length, a.length),
  }
}

function bump(map, k, init) {
  if (!map.has(k)) map.set(k, init())
  return map.get(k)
}

// ------------------------------------------------------------------ the numbers

/* opts.from / opts.to: ISO times; orders placed outside are left out (set-up
   and practice orders before service). */
export function computeReport(data, opts = {}) {
  const { event } = data
  const from = opts.from ? ms(opts.from) : -Infinity
  const to = opts.to ? ms(opts.to) : Infinity
  const allOrders = data.orders
  const orders = allOrders.filter(o => { const t = ms(o.created_at); return t >= from && t <= to })
  const orderIds = new Set(orders.map(o => o.id))
  const excluded = allOrders.length - orders.length

  const tableNo = new Map(data.tables.map(t => [t.id, t.table_number]))
  const captainName = new Map(data.captains.map(c => [c.id, c.name]))
  const waiterName = new Map(data.waiters.map(w => [w.id, w.name || w.waiter_number || '?']))
  const catById = new Map(data.categories.map(c => [c.id, c]))
  const dishById = new Map(data.menuItems.map(m => [m.id, m]))
  const courseOf = (dish, cat) => (dish?.course || cat?.course || cat?.name || 'Other').trim()

  // KOTs of the orders (cancel slips are prints, not KOTs)
  const kots = data.kots.filter(k => (k.kind || 'order') === 'order' && orderIds.has(k.order_id))
  const kotsByOrder = new Map()
  for (const k of kots) bump(kotsByOrder, k.order_id, () => []).push(k)

  // The KOT that carried a dish: same dish name on it, else same category,
  // else the order's only KOT. A KOT someone worked on wins over an open one.
  const kotFor = (orderId, dish, catId) => {
    const list = kotsByOrder.get(orderId) || []
    if (!list.length) return null
    const worked = l => l.find(k => k.status !== 'open') || l[0]
    const byName = list.filter(k => (Array.isArray(k.items) ? k.items : []).some(i => key(i?.name) === key(dish?.name)))
    if (byName.length) return worked(byName)
    const byCat = list.filter(k => catId && k.category_id === catId)
    if (byCat.length) return worked(byCat)
    return list.length === 1 ? list[0] : null
  }

  // ---- orders
  const O = orders.map(o => {
    const ks = kotsByOrder.get(o.id) || []
    const assignedTimes = [o.assigned_at, ...ks.map(k => k.assigned_at)].filter(Boolean).sort()
    const deliveredTimes = ks.filter(k => k.status === 'delivered').map(k => k.delivered_at).filter(Boolean).sort()
    const accepted = !!(o.assigned_at || o.waiter_id || o.status === 'in_progress' || o.status === 'delivered'
      || ks.some(k => k.waiter_id || k.assigned_at || k.status === 'delivered'))
    const deliveredAt = o.status === 'delivered' ? (o.delivered_at || deliveredTimes.at(-1) || null) : null
    const acceptedAt = assignedTimes[0] || null
    const status = o.status === 'delivered' ? 'delivered' : o.status === 'cancelled' ? 'cancelled' : 'open'
    return {
      id: o.id, ref: '#' + String(o.id).slice(-6).toUpperCase(), status, rawStatus: o.status, accepted,
      placedAt: o.created_at, acceptedAt, deliveredAt, cancelledAt: o.cancelled_at || null,
      table: tableNo.get(o.table_id) ?? null, captain: captainName.get(o.captain_id) || null,
      waiter: waiterName.get(o.waiter_id) || o.assigned_waiter_name || null,
      wait: deliveredAt ? mins(o.created_at, deliveredAt) : null,
      pickup: deliveredAt && acceptedAt ? mins(acceptedAt, deliveredAt) : null,
      toAccept: acceptedAt ? mins(o.created_at, acceptedAt) : null,
      cancelReason: o.cancel_reason || null, plates: 0, platesServed: 0, platesCancelled: 0, lines: 0,
    }
  })
  const orderById = new Map(O.map(o => [o.id, o]))

  // ---- dish lines
  const lines = []
  for (const it of data.items) {
    const o = orderById.get(it.order_id)
    if (!o) continue
    const dish = dishById.get(it.menu_item_id) || { name: it.item_name || 'Dish', id: it.menu_item_id }
    const cat = catById.get(dish.category_id) || null
    const k = kotFor(o.id, dish, dish.category_id)
    const qty = Math.max(0, Number(it.quantity) || 0)
    const cut = Math.max(0, Number(it.cancelled_qty) || 0)
    let served = 0
    let cancelled = cut
    let open = 0
    if (o.status === 'cancelled' || k?.status === 'cancelled') cancelled += qty
    // its KOT delivered, or the whole order delivered (a KOT left open on a
    // delivered order: the order says served)
    else if (k?.status === 'delivered' || o.status === 'delivered') served = qty
    else open = qty
    const deliveredAt = served ? (k?.status === 'delivered' && k.delivered_at ? k.delivered_at : o.deliveredAt) : null
    const line = {
      order: o, dishId: dish.id, dish: cleanName(dish.name), veg: dish.is_veg !== false, live: !!dish.is_live_counter,
      category: cat?.name || 'Other', course: courseOf(dish, cat), kot: k,
      ordered: qty + cut, served, cancelled, open, cancelledBy: cut ? (it.cancelled_by || '') : '',
      wait: deliveredAt ? mins(o.placedAt, deliveredAt) : null,
    }
    lines.push(line)
    o.lines++
    o.plates += line.ordered
    o.platesServed += served
    o.platesCancelled += cancelled
  }

  // ---- headline
  const delivered = O.filter(o => o.status === 'delivered')
  const waits = delivered.map(o => o.wait)
  const sum = f => lines.reduce((s, l) => s + f(l), 0)
  const first = O.map(o => o.placedAt).sort()[0] || null
  const last = O.map(o => o.placedAt).sort().at(-1) || null
  const lastDelivery = delivered.map(o => o.deliveredAt).filter(Boolean).sort().at(-1) || null
  const usedTables = new Set(O.map(o => o.table).filter(v => v != null))
  const usedCaptains = new Set(O.map(o => o.captain).filter(Boolean))
  const runnerOf = k => (k.waiter_id && waiterName.get(k.waiter_id)) || k.waiter_label || k.delivered_by_name || null
  const usedRunners = new Set([...kots.map(runnerOf), ...O.map(o => o.waiter)].filter(Boolean))
  const headline = {
    received: O.length,
    accepted: O.filter(o => o.accepted).length,
    delivered: delivered.length,
    cancelled: O.filter(o => o.status === 'cancelled').length,
    open: O.filter(o => o.status === 'open').length,
    platesOrdered: sum(l => l.ordered),
    platesServed: sum(l => l.served),
    platesCancelled: sum(l => l.cancelled),
    platesOpen: sum(l => l.open),
    dishLines: lines.length,
    dishes: new Set(lines.map(l => key(l.dish))).size,
    categories: new Set(lines.map(l => l.category)).size,
    courses: new Set(lines.map(l => l.course)).size,
    kots: kots.length,
    kotsDelivered: kots.filter(k => k.status === 'delivered').length,
    kotsCancelled: kots.filter(k => k.status === 'cancelled').length,
    tables: usedTables.size,
    captains: usedCaptains.size,
    runners: usedRunners.size,
    first, last, lastDelivery,
    serviceMinutes: first && (lastDelivery || last) ? mins(first, lastDelivery || last) : null,
    wait: timeStats(waits),
    pickup: timeStats(delivered.map(o => o.pickup)),
    toAccept: timeStats(O.map(o => o.toAccept)),
    excluded,
  }

  // ---- delivery-time bands and histogram (orders delivered)
  const BANDS = [[0, 5, 'Up to 5 min'], [5, 10, '5 - 10 min'], [10, 15, '10 - 15 min'], [15, 20, '15 - 20 min'], [20, 30, '20 - 30 min'], [30, Infinity, 'Over 30 min']]
  const bands = BANDS.map(([a, b, label]) => {
    const n = waits.filter(w => w != null && (a === 0 ? w <= b : w > a && w <= b)).length
    return { label, n, share: share(n, waits.filter(w => w != null).length) }
  })
  const histogram = Array.from({ length: 31 }, (_, i) => ({ label: i === 30 ? '30+' : String(i + 1), n: 0 }))
  for (const w of waits) if (w != null) histogram[Math.min(30, Math.max(0, Math.ceil(w) - 1))].n++

  // ---- timeline: orders per 15 minutes, KOTs per 10 minutes, hour by hour
  const slot = (t, m) => Math.floor(ms(t) / (m * 60000)) * m * 60000
  const series = (rows, at, m, split) => {
    if (!rows.length) return []
    const times = rows.map(r => slot(at(r), m)).filter(Number.isFinite)
    if (!times.length) return []
    const a = Math.min(...times)
    const b = Math.max(...times)
    const out = []
    for (let t = a; t <= b; t += m * 60000) out.push({ at: new Date(t).toISOString(), n: 0, parts: {} })
    for (const r of rows) {
      const t = slot(at(r), m)
      if (!Number.isFinite(t)) continue
      const s = out[Math.round((t - a) / (m * 60000))]
      s.n++
      if (split) { const p = split(r); s.parts[p] = (s.parts[p] || 0) + 1 }
    }
    return out
  }
  const orders15 = series(O, o => o.placedAt, 15, o => o.status)
  const kots10 = series(kots, k => k.created_at, 10)
  const hours = series(O, o => o.placedAt, 60).map(h => {
    const inHour = O.filter(o => slot(o.placedAt, 60) === ms(h.at))
    return {
      at: h.at, orders: inHour.length,
      plates: inHour.reduce((s, o) => s + o.plates, 0),
      delivered: inHour.filter(o => o.status === 'delivered').length,
      cancelled: inHour.filter(o => o.status === 'cancelled').length,
      medianWait: median(inHour.map(o => o.wait)),
    }
  })
  const busiest15 = orders15.reduce((m, s) => (s.n > (m?.n || 0) ? s : m), null)
  const busiest10 = kots10.reduce((m, s) => (s.n > (m?.n || 0) ? s : m), null)

  // ---- groups: course, category, dish, table, captain, runner
  const group = (keyOf, nameOf) => {
    const m = new Map()
    for (const l of lines) {
      const g = bump(m, keyOf(l), () => ({ name: nameOf(l), lines: 0, orders: new Set(), ordered: 0, served: 0, cancelled: 0, open: 0, waits: [], kots: new Set(), extra: l }))
      g.lines++
      g.orders.add(l.order.id)
      g.ordered += l.ordered
      g.served += l.served
      g.cancelled += l.cancelled
      g.open += l.open
      if (l.wait != null) g.waits.push(l.wait)
      if (l.kot) g.kots.add(l.kot.id)
    }
    return [...m.values()].map(g => ({
      name: g.name, lines: g.lines, orders: g.orders.size, kots: g.kots.size, ordered: g.ordered, served: g.served,
      cancelled: g.cancelled, open: g.open, ...timeStats(g.waits), sample: g.extra,
    }))
  }
  // Courses in the event's own order (Control > Courses), then the menu's order.
  const courseOrder = new Map()
  for (const c of Array.isArray(event.courses) ? event.courses : []) {
    const n = String((c && typeof c === 'object' ? c.name : c) || '').trim()
    if (n && !courseOrder.has(n)) courseOrder.set(n, courseOrder.size)
  }
  for (const c of [...data.categories].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))) {
    const n = (c.course || c.name || '').trim()
    if (n && !courseOrder.has(n)) courseOrder.set(n, courseOrder.size)
  }
  const courses = group(l => l.course, l => l.course).sort((a, b) => (courseOrder.get(a.name) ?? 999) - (courseOrder.get(b.name) ?? 999) || b.ordered - a.ordered)
  const categories = group(l => l.category, l => l.category).map(g => ({ ...g, course: g.sample.course })).sort((a, b) => b.ordered - a.ordered)
  const dishes = group(l => key(l.dish), l => l.dish).map(g => ({ ...g, category: g.sample.category, course: g.sample.course, veg: g.sample.veg, live: g.sample.live })).sort((a, b) => b.ordered - a.ordered || a.name.localeCompare(b.name))

  const perOrder = (keyOf) => {
    const m = new Map()
    for (const o of O) {
      const k = keyOf(o)
      if (k == null || k === '') continue
      const g = bump(m, k, () => ({ name: k, orders: 0, delivered: 0, cancelled: 0, open: 0, plates: 0, served: 0, waits: [] }))
      g.orders++
      g[o.status]++
      g.plates += o.plates
      g.served += o.platesServed
      if (o.wait != null) g.waits.push(o.wait)
    }
    return [...m.values()].map(g => ({ ...g, ...timeStats(g.waits), waits: undefined }))
  }
  const tables = perOrder(o => o.table).sort((a, b) => Number(a.name) - Number(b.name))
  const captains = perOrder(o => o.captain).sort((a, b) => b.orders - a.orders)

  // Runners: the KOTs (or orders) they were given and delivered.
  const rm = new Map()
  const kotOrders = new Set(kots.map(k => k.order_id))
  for (const k of kots) {
    const name = runnerOf(k)
    if (!name) continue
    const g = bump(rm, name, () => ({ name, given: 0, delivered: 0, cancelled: 0, plates: 0, pickups: [], waits: [] }))
    g.given++
    const plates = (Array.isArray(k.items) ? k.items : []).reduce((s, i) => s + (Number(i?.qty) || 0), 0)
    if (k.status === 'delivered') {
      g.delivered++
      g.plates += plates
      const o = orderById.get(k.order_id)
      g.pickups.push(mins(k.assigned_at, k.delivered_at))
      if (o) g.waits.push(mins(o.placedAt, k.delivered_at))
    } else if (k.status === 'cancelled') g.cancelled++
  }
  for (const o of O) {
    if (kotOrders.has(o.id) || !o.waiter) continue // orders without KOTs (older events): by order
    const g = bump(rm, o.waiter, () => ({ name: o.waiter, given: 0, delivered: 0, cancelled: 0, plates: 0, pickups: [], waits: [] }))
    g.given++
    if (o.status === 'delivered') { g.delivered++; g.plates += o.platesServed; g.pickups.push(o.pickup); g.waits.push(o.wait) }
    else if (o.status === 'cancelled') g.cancelled++
  }
  const runners = [...rm.values()].map(g => ({ ...g, pickup: median(g.pickups), wait: median(g.waits), pickups: undefined, waits: undefined }))
    .sort((a, b) => b.delivered - a.delivered || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }))

  // ---- quickest / longest
  const timed = delivered.filter(o => o.wait != null)
  const quickest = [...timed].sort((a, b) => a.wait - b.wait).slice(0, 10)
  const longest = [...timed].sort((a, b) => b.wait - a.wait).slice(0, 10)

  // ---- cancellations
  const cancelledOrders = O.filter(o => o.status === 'cancelled')
  const byWho = {}
  for (const l of lines) {
    if (!l.cancelled) continue
    const who = l.order.status === 'cancelled' ? 'Whole order cancelled'
      : l.kot?.status === 'cancelled' ? 'KOT cancelled at the desk'
        : l.cancelledBy === 'guest' ? 'Dishes cancelled by the guest'
          : l.cancelledBy === 'captain' ? 'Dishes cancelled by the captain'
            : l.cancelledBy ? `Dishes cancelled (${l.cancelledBy})` : 'Dishes cancelled'
    byWho[who] = (byWho[who] || 0) + l.cancelled
  }
  const reasons = {}
  for (const o of cancelledOrders) { const r = o.cancelReason || 'No reason given'; reasons[r] = (reasons[r] || 0) + 1 }
  const cancelledDishes = dishes.filter(d => d.cancelled).sort((a, b) => b.cancelled - a.cancelled).slice(0, 15)

  // ---- help requests and feedback
  const sosIn = data.sos.filter(s => { const t = ms(s.created_at); return t >= from && t <= to })
  const sosTypes = {}
  for (const s of sosIn) { const t = String(s.request_type || 'help').replace(/_/g, ' '); sosTypes[t] = (sosTypes[t] || 0) + 1 }
  const sosItems = {}
  const sosIds = new Set(sosIn.map(s => s.id))
  for (const i of data.sosItems) if (sosIds.has(i.sos_request_id)) sosItems[i.item_name || 'Item'] = (sosItems[i.item_name || 'Item'] || 0) + (Number(i.quantity) || 1)
  const help = {
    total: sosIn.length, types: sosTypes, items: sosItems,
    resolved: sosIn.filter(s => s.status === 'resolved').length,
    toResolve: timeStats(sosIn.map(s => mins(s.created_at, s.resolved_at))),
    toAcknowledge: timeStats(sosIn.map(s => mins(s.created_at, s.acknowledged_at))),
  }
  const fb = data.feedback.filter(f => { const t = ms(f.created_at); return t >= from && t <= to })
  const avgOf = k => average(fb.map(f => (f[k] ? Number(f[k]) : null)))
  const feedback = {
    total: fb.length, rating: avgOf('rating'), food: avgOf('food_rating'), service: avgOf('service_rating'),
    presentation: avgOf('presentation_rating'), app: avgOf('app_experience_rating'),
    stars: [5, 4, 3, 2, 1].map(s => ({ s, n: fb.filter(f => Number(f.rating) === s).length })),
    comments: fb.filter(f => String(f.comment || '').trim()).map(f => ({ name: f.guest_name || '', table: f.table_number ?? '', rating: f.rating, comment: String(f.comment).trim() })),
  }

  return {
    event, opts, generatedAt: new Date().toISOString(), headline, bands, histogram, orders15, kots10, hours,
    busiest15, busiest10, courses, categories, dishes, tables, captains, runners, quickest, longest,
    cancellations: { orders: cancelledOrders.length, byWho, reasons, dishes: cancelledDishes },
    help, feedback, isCaptain: (event.service_mode || '') === 'captain' || usedCaptains.size > 0,
  }
}

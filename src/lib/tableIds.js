import { supabase } from './supabase'

/* The event's tables, number -> id, kept on the captain's tablet (v2.31).

   Place Order used to look the table up first. On a weak Wi-Fi that look-up alone could
   take 15 s and fail, and the order was never sent. The list is loaded once when the
   captain sees the tables (and every 5 minutes), so Place Order needs one request only. */
const KEY = 'ss_table_ids:'
const mem = {}
const loadedAt = {}

function read(eventId) {
  if (mem[eventId]) return mem[eventId]
  try { mem[eventId] = JSON.parse(localStorage.getItem(KEY + eventId) || 'null') || {} } catch { mem[eventId] = {} }
  return mem[eventId]
}
function keep(eventId, map) {
  mem[eventId] = map
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k?.startsWith(KEY) && k !== KEY + eventId) localStorage.removeItem(k) }
    localStorage.setItem(KEY + eventId, JSON.stringify(map))
  } catch { /* private window: kept for this page only */ }
}

export function knownTableId(eventId, n) { return read(eventId)[n] || null }
export function forgetTableId(eventId, n) { const m = { ...read(eventId) }; delete m[n]; keep(eventId, m) }
export function rememberTableId(eventId, n, id) { keep(eventId, { ...read(eventId), [n]: id }) }

export async function warmTableIds(eventId, everyMs = 300000) {
  if (!eventId || Date.now() - (loadedAt[eventId] || 0) < everyMs) return
  const { data, error } = await supabase.from('tables').select('id,table_number').eq('event_id', eventId).order('created_at').limit(1000)
  if (error || !data) return
  loadedAt[eventId] = Date.now()
  const map = {}
  for (const t of data) if (t.table_number != null && !map[t.table_number]) map[t.table_number] = t.id   // the oldest row, as Place Order takes
  keep(eventId, map)
}

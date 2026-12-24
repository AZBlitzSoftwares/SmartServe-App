import { useEffect, useMemo, useState } from 'react'
import { supabase } from './supabase'
import { getDeviceId } from './deviceId'
import { stationLabel, stationStatus, setStation, stationEventId, onStationChange } from './printStation'
import { stationsOn } from './stationsOn'

/* Operating stations (db/2026-12-24_operating_stations.sql), guest and captain events.

   events.stations   null = off, else { on, share: 'kot' | 'order', virtual (tests),
                       list: [{ no, name, auto, paused }] }
   kitchens          the KOT printers: station_no, printer_ip (none = the USB printer of
                     the station's laptop), prints (null = everything, else
                     [{ course }] or [{ course, cat }], by name)
   kots              station_no; auto_at = printed by itself, without a waiter;
                     print_status 'station' = waits for the station's laptop

   The database picks the station and printer of every new KOT; the screens only
   show it and set it up. */

export const MAX_STATIONS = 4
export const MAX_PRINTERS = 4   // per station

export { stationsOn }
export const isUsb = p => !String(p?.printer_ip || '').trim() && !String(p?.cloud_print_id || '').trim()
const low = v => String(v ?? '').trim().toLowerCase()

// A KOT from before stations were on, or of a station that was taken away: Station 1
export function stationNoOf(rec, st) {
  if (!stationsOn(st)) return null
  const n = rec?.station_no
  return st.list.some(s => s.no === n) ? n : st.list[0].no
}
export const stationName = (st, no) => st?.list?.find(s => s.no === no)?.name || 'Station ' + no

/* ---- what a printer prints ------------------------------------------------ */

export function prints(list, course, cat) {
  if (!Array.isArray(list)) return true
  return list.some(x => low(x.course) === low(course) && (x.cat == null || low(x.cat) === low(cat)))
}

/* The menu as courses with their categories, in menu order:
   [{ course: 'Starters', cats: ['Veg Starters', 'Tandoor'] }]. Dishes without a
   course come last under course ''. */
export function menuUnits(cats, dishes, courseOrder) {
  const order = (Array.isArray(courseOrder) ? courseOrder : []).map(low)
  const byCourse = new Map()
  const sorted = [...(cats || [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
  for (const c of sorted) {
    const name = String(c.name || '').trim()
    const courses = [...new Set((dishes || []).filter(d => d.category_id === c.id).map(d => String(d.course || '').trim()))]
    for (const course of courses) {
      const k = low(course)
      if (!byCourse.has(k)) byCourse.set(k, { course, cats: [] })
      const u = byCourse.get(k)
      if (!u.cats.some(x => low(x) === low(name))) u.cats.push(name)
    }
  }
  const pos = u => { if (!u.course) return 1e6; const i = order.indexOf(low(u.course)); return i < 0 ? 1e5 : i }
  return [...byCourse.values()].sort((a, b) => pos(a) - pos(b))
}

// Back to the short form: a whole course as one line; everything ticked = null
function pack(units, has) {
  const out = []
  let all = true
  for (const u of units) {
    const on = u.cats.filter(c => has(u.course, c))
    if (on.length === u.cats.length) out.push({ course: u.course })
    else { all = false; for (const c of on) out.push({ course: u.course, cat: c }) }
  }
  return all && units.length ? null : out
}
export const setCourse = (list, units, course, on) => pack(units, (c, k) => (low(c) === low(course) ? on : prints(list, c, k)))
export const setCat = (list, units, course, cat, on) => pack(units, (c, k) => (low(c) === low(course) && low(k) === low(cat) ? on : prints(list, c, k)))

/* "Share out the courses": every course (or, with fewer courses than printers, every category) on
   one printer, in menu order, about the same number of categories each. */
export function shareOut(units, n) {
  const byCourse = units.length >= n
  const atoms = byCourse ? units.map(u => ({ w: u.cats.length, has: c => low(c) === low(u.course) }))
    : units.flatMap(u => u.cats.map(k => ({ w: 1, has: (c, x) => low(c) === low(u.course) && low(x) === low(k) })))
  const groups = Array.from({ length: n }, () => [])
  let left = atoms.reduce((s, a) => s + a.w, 0), i = 0
  for (let j = 0; j < n; j++) {
    const goal = left / (n - j)
    let sum = 0
    while (i < atoms.length && (j === n - 1 || (atoms.length - i > n - 1 - j && (!sum || sum + atoms[i].w / 2 <= goal)))) { groups[j].push(atoms[i]); sum += atoms[i].w; i++ }
    left -= sum
  }
  return groups.map(g => pack(units, (c, k) => g.some(a => a.has(c, k))) || (n > 1 ? units.map(u => ({ course: u.course })) : null))
}

/* The printers an event already had (Control > KOT printing: a printer per course or
   category) become Station 1's printers and keep printing exactly the same things. */
export function printsFromOldSetup(units, printers, cats, byCourse) {
  const act = printers.filter(p => p.is_active !== false)
  const def = act.find(p => p.is_default) || act[0]
  const of = (course, cat) => {
    if (byCourse && course) {
      const p = act.find(x => (Array.isArray(x.courses) ? x.courses : []).some(c => low(c) === low(course)))
      if (p) return p
    }
    const c = cats.find(x => low(x.name) === low(cat) && x.kitchen_id && act.some(p => p.id === x.kitchen_id))
    return (c && act.find(p => p.id === c.kitchen_id)) || def
  }
  return new Map(act.map(p => [p.id, pack(units, (course, cat) => of(course, cat)?.id === p.id)]))
}

/* ---- the event's stations, kept fresh ------------------------------------- */

const CHANGED = 'ss-stations-changed'
export function tellStations(eventId, stations) {
  try { window.dispatchEvent(new CustomEvent(CHANGED, { detail: { eventId, stations } })) } catch { /* old browser */ }
}

/* Another desk may change the stations (Station 1 decides for the others): read again
   every few seconds. A database without the update: off, and not asked again. */
export function useStations(eventData) {
  const id = eventData?.id
  const [st, setSt] = useState(eventData?.stations || null)
  const [forId, setForId] = useState(id)
  if (forId !== id) { setForId(id); setSt(eventData?.stations || null) }
  useEffect(() => {
    if (!id || eventData?.maestro || eventData?.multi_kitchen) return
    let stop = false, timer = null
    const put = s => setSt(cur => (JSON.stringify(cur) === JSON.stringify(s) ? cur : s))
    async function load() {
      const { data, error } = await supabase.from('events').select('stations').eq('id', id).maybeSingle()
      if (stop) return
      if (error && /stations/.test(String(error.message || ''))) return   // no such column yet
      if (!error && data) put(data.stations || null)
      timer = setTimeout(load, 5000)
    }
    load()
    const now = e => { if (e.detail?.eventId === id) put(e.detail.stations || null) }
    window.addEventListener(CHANGED, now)
    return () => { stop = true; clearTimeout(timer); window.removeEventListener(CHANGED, now) }
  }, [id, eventData?.maestro, eventData?.multi_kitchen])
  return stationsOn(st) ? st : null
}

/* ---- virtual printers (tests) ---------------------------------------------- */

export const virtualOn = st => stationsOn(st) && st.virtual === true
export const virtualUrl = eventId => '/printers?event=' + eventId
export async function setVirtual(eventId, on) {
  const { data, error } = await supabase.rpc('ss_virtual_printers', { p_event: eventId, p_on: on })
  if (!error && data) tellStations(eventId, data)
  return error ? { error: /ss_virtual_printers|PGRST202/.test(error.message + error.code) ? 'The database needs the update first: run 2026-12-24_operating_stations.sql in Supabase.' : error.message } : { stations: data }
}

/* ---- network printers: one laptop prints them all --------------------------- */

export const isNet = p => !!String(p?.printer_ip || '').trim() && !/^virtual/i.test(String(p.printer_ip).trim())
// The event laptop's own desk (http://localhost:8080): it prints the network printers by itself
export const onServerLaptop = () => typeof window !== 'undefined' && !!window.__SS_LOCAL__ && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)
const NET_OFF = 'ss_net_print_off:'
export const netPrintOffByHand = id => { try { return localStorage.getItem(NET_OFF + id) === '1' } catch { return false } }
export function setNetPrint(eventId, on) {
  try {
    localStorage.removeItem('ss_net_print_auto')   // switched by hand: it stays with this event
    if (on) localStorage.removeItem(NET_OFF + eventId); else localStorage.setItem(NET_OFF + eventId, '1')
  } catch { /* private mode */ }
  setStation(eventId, on)
}
export const netPrintHere = eventId => stationEventId() === eventId

/* Who prints the network printers: { here, by (another laptop's name), silent } */
export function useNetPrinting(eventId, on) {
  const [v, setV] = useState(null)
  useEffect(() => {
    if (!eventId || !on) return
    let stop = false
    const load = async () => {
      const s = await stationStatus(eventId).catch(() => null)
      if (stop || !s || s.error) return
      const here = netPrintHere(eventId)
      setV({ here, by: !here && s.station && s.active ? (s.label || s.station) : null, last: !here && s.station && !s.active ? (s.label || s.station) : null })
    }
    load()
    const t = setInterval(load, 4000)
    const off = onStationChange(load)
    return () => { stop = true; clearInterval(t); off() }
  }, [eventId, on])
  return on ? v : null
}

/* ---- which station this screen shows (each device remembers it) ------------ */

const PICK = 'ss_station_v1:'
export function pickedStation(eventId) {
  try { return parseInt(localStorage.getItem(PICK + eventId) || '0', 10) || 0 } catch { return 0 }
}
export function savePickedStation(eventId, no) {
  try { localStorage.setItem(PICK + eventId, String(no || 0)) } catch { /* private mode */ }
}

/* ---- which printer of a station this screen shows (each device remembers it) ---- */

// A tablet beside a printer shows only that printer's KOTs. null = all printers of the station.
const PRN = 'ss_printer_v1:'
function pickedPrinter(eventId, no) {
  try { return localStorage.getItem(PRN + eventId + ':' + no) || null } catch { return null }
}
function savePickedPrinter(eventId, no, id) {
  try { if (id) localStorage.setItem(PRN + eventId + ':' + no, id); else localStorage.removeItem(PRN + eventId + ':' + no) } catch { /* private mode */ }
}
// The station's printers in their order, one that is switched off for now included: its slips are still being served
const printersAt = (printers, no) => (printers || []).filter(p => p.station_no === no)
  .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.id).localeCompare(String(b.id)))
// A KOT without one of these printers (printed at the desk, its printer was removed) counts for the first one
export const printerIdOf = (kot, list) => (list.some(p => p.id === kot?.kitchen_id) ? kot.kitchen_id : list[0]?.id || null)

/* listOf(station): its printers; prnOf(station): the one this screen shows, or null;
   pickPrn(station, id): show that one (null = all) */
export function usePrinterPick(eventId, printers) {
  const [tapped, setTapped] = useState(null)   // { key, id }
  return useMemo(() => {
    const lists = {}, seen = {}
    const listOf = no => (lists[no] ||= printersAt(printers, no))
    const read = no => {
      const key = eventId + ':' + no
      const id = tapped && tapped.key === key ? tapped.id : pickedPrinter(eventId, no)
      if (!id || !printers.length) return id     // the printers are not loaded yet
      return listOf(no).length > 1 && listOf(no).some(p => p.id === id) ? id : null
    }
    const prnOf = no => (!no ? null : no in seen ? seen[no] : (seen[no] = read(no)))
    const pickPrn = (no, id) => { savePickedPrinter(eventId, no, id); setTapped({ key: eventId + ':' + no, id }) }
    return { listOf, prnOf, pickPrn }
  }, [eventId, printers, tapped])
}

/* A printer fails in the middle of the service: it is switched off (is_active false, so new KOTs
   skip it) and what still waits for it goes to the station's other printers, one by one. What is
   being tried on it right now fails a moment later: looked at again for half a minute. */
export const switchedOff = p => p.is_active === false && p.station_no != null
async function sendWaitingOn(eventId, off, others) {
  const { data, error } = await supabase.from('kots').select('id,print_status,created_at').eq('event_id', eventId).eq('kitchen_id', off.id)
    .eq('kind', 'order').eq('status', 'open').in('print_status', ['queued', 'failed', 'station', 'held']).order('created_at')
  if (error) return error.message
  for (const [i, k] of (data || []).entries()) {
    const to = others[i % others.length]
    const next = k.print_status === 'held' ? 'held' : isUsb(to) ? 'station' : 'queued'
    const r = await supabase.from('kots').update({ kitchen_id: to.id, print_status: next, print_attempts: 0, last_error: null })
      .eq('id', k.id).eq('status', 'open').eq('print_status', k.print_status)
    if (r.error) return r.error.message
  }
  return ''
}
export async function printWithout(eventId, off, others) {
  const { error } = await supabase.from('kitchens').update({ is_active: false }).eq('id', off.id)
  if (error) return error.message
  const e = await sendWaitingOn(eventId, off, others)
  if (e) return e
  ;(async () => { for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 3000)); await sendWaitingOn(eventId, off, others) } })().catch(() => {})
  return ''
}
export async function printerBack(id) {
  const { error } = await supabase.from('kitchens').update({ is_active: true }).eq('id', id)
  return error ? error.message : ''
}

/* ---- which station a laptop belongs to (components/supervisor/StationHome) ---- */

export const stationRole = no => 'station_' + no
export const stationOfRole = role => { const m = /^station_([1-9])$/.exec(role || ''); return m ? Number(m[1]) : 0 }
const HOME = 'ss_home_station:'
// null = not asked yet on this laptop, 0 = main desk, else the station
export function homeStation(eventId) {
  try { const v = localStorage.getItem(HOME + eventId); return v == null ? null : parseInt(v, 10) || 0 } catch { return null }
}
export function saveHomeStation(eventId, no) {
  try { localStorage.setItem(HOME + eventId, String(no || 0)) } catch { /* private mode */ }
}
export const touchOnly = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
const DESK_OFF = 'ss_station_print_off:'
/* The laptop of a station with a USB printer prints it by itself, unless another laptop was
   chosen before, it was stopped here by hand, or this is a tablet or phone. */
export async function printHomeByItself(eventId, no) {
  if (touchOnly()) return
  try { if (localStorage.getItem('ss_autoprint') === 'off' || localStorage.getItem(DESK_OFF + eventId + ':' + no)) return } catch { /* private mode */ }
  const d = await stationDesks(eventId)
  if (d && !d.some(x => x.station === no)) await takeStation(eventId, no)
}

// Pause: new KOTs go to the other stations. Read again first: another desk may have changed the stations.
export async function pauseStation(eventId, no, paused) {
  const { data, error } = await supabase.from('events').select('stations').eq('id', eventId).single()
  if (error || !data?.stations) return error?.message || 'try again'
  const next = { ...data.stations, list: data.stations.list.map(s => (s.no === no ? { ...s, paused } : s)) }
  const r = await supabase.from('events').update({ stations: next }).eq('id', eventId)
  if (r.error) return r.error.message
  tellStations(eventId, next)
  return ''
}

// The stations' own logins: rows in supervisors with role station_1 … station_4
const newPin = () => String(1000 + Math.floor(Math.random() * 9000))
export async function makeStationLogins(eventId, nos) {
  const { data, error } = await supabase.from('supervisors').select('id,role').eq('event_id', eventId).like('role', 'station_%').eq('is_active', true)
  if (error) return error.message
  const have = new Set((data || []).map(r => r.role))
  const rows = nos.filter(n => !have.has(stationRole(n))).map(n => ({ event_id: eventId, name: 'Station ' + n, pin: newPin(), role: stationRole(n), is_active: true }))
  if (!rows.length) return ''
  const r = await supabase.from('supervisors').insert(rows)
  return r.error ? r.error.message : ''
}
export const dropStationLogins = (eventId, nos) => supabase.from('supervisors').delete().eq('event_id', eventId).in('role', nos.map(stationRole))

/* ---- the laptop that prints a station's USB slips --------------------------- */

const DESKS = 'ss-station-desks-changed'
export const tellDesks = () => { try { window.dispatchEvent(new Event(DESKS)) } catch { /* old browser */ } }
export const onDesksChanged = f => { window.addEventListener(DESKS, f); return () => window.removeEventListener(DESKS, f) }

export async function stationDesks(eventId) {
  const { data, error } = await supabase.rpc('ss_station_desks', { p_event: eventId })
  return error ? null : (data || [])
}
export async function takeStation(eventId, no, pin = null) {
  const { data, error } = await supabase.rpc('ss_station_take', { p_event: eventId, p_station: no, p_device: getDeviceId(), p_label: stationLabel(), p_pin: pin })
  if (!error && data?.ok) { try { localStorage.removeItem(DESK_OFF + eventId + ':' + no) } catch { /* private mode */ } tellDesks() }
  return error ? { ok: false, error: error.message } : data
}
export async function releaseStation(eventId, no) {
  try { localStorage.setItem(DESK_OFF + eventId + ':' + no, '1') } catch { /* private mode */ }
  const { error } = await supabase.rpc('ss_station_release', { p_event: eventId, p_station: no, p_device: getDeviceId() })
  tellDesks()
  return !error
}

/* A browser prints on one printer only. The second (third) USB printer of a station's laptop
   has its own small window (/printer, pages/PrinterWindow); while it is open it prints that
   printer's slips, else they come out on the laptop's main printer. */
export const WINDOW_OPEN_S = 20   // as ss_printer_window() in the database
export async function printerWindows(eventId) {
  const { data, error } = await supabase.rpc('ss_printer_windows', { p_event: eventId })
  return error ? [] : (data || []).map(w => ({ ...w, open: w.silent < WINDOW_OPEN_S }))
}
export function usePrinterWindows(eventId, on) {
  const [list, setList] = useState([])
  useEffect(() => {
    if (!eventId || !on) return
    let stop = false
    const load = async () => { const l = await printerWindows(eventId); if (!stop) setList(l) }
    load()
    const t = setInterval(load, 4000)
    return () => { stop = true; clearInterval(t) }
  }, [eventId, on])
  return list
}
/* USB printers of a station that still need their own window: all but one (the desk window
   prints on one), or all when no laptop was chosen for the desk window on auto-print. */
export function windowsMissing(usbPrinters, windows) {
  const closed = usbPrinters.filter(p => !windows.some(w => w.kitchen === p.id && w.open))
  return usbPrinters.length > 1 ? closed.slice(1) : []
}

// [{ station, device, label, silent (seconds), mine, there }]
export function useStationDesks(eventId, on) {
  const [desks, setDesks] = useState([])
  useEffect(() => {
    if (!eventId || !on) return
    let stop = false
    const load = async () => {
      const d = await stationDesks(eventId)
      if (!stop && d) setDesks(d.map(x => ({ ...x, mine: x.device === getDeviceId(), there: x.silent <= 90 })))
    }
    load()
    const t = setInterval(load, 5000)
    const off = onDesksChanged(load)
    return () => { stop = true; clearInterval(t); off() }
  }, [eventId, on])
  return desks
}

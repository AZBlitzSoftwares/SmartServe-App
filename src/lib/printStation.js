/* Printing straight from the Control Desk (no Print Hub to install).

   When "Print from this laptop" is on, this browser does what the Print Hub does: it takes the
   event's queued KOTs from the server (hub_claim_kots), prints each one on its kitchen's Epson
   printer with Epson's web printing (ePOS-Print, the same request as "Test print from this
   browser"), falls back to the kitchen's backup printer, reports the result (hub_report) and
   the printer's status (hub_printer_status: "online" also re-sends KOTs that failed on it).
   The KOT is the Print Hub's own layout (printhub/escpos.mjs), sent as raw ESC/POS.

   Needs: this laptop on the printers' Wi-Fi, Chrome (allow "devices on your local network"),
   and this page open.

   One printing laptop per event (db/2026-10-14_maestro_v6.sql, print_stations): switching on
   asks the server for the event (ps_take). While another laptop or a Print Hub is printing and
   answering, this one cannot switch on, except with an admin PIN (it then takes printing over and
   the other one stops by itself). A printing laptop silent for 90 seconds can be replaced without
   the PIN. A laptop that loses printing to another one switches itself off and says so. */
import { supabase } from './supabase'
import { laptopLive, onLive } from './laptopLive'
import { stationsOn } from './stationsOn'
import { eposBase, eposCommandXml, eposLinesXml, eposProbe, eposSend } from './eposPrint'

const KEY = 'ss_print_station'
const NAME_KEY = 'ss_print_station_name'
const LABEL_KEY = 'ss_print_station_label'
const CHANGED = 'ss-print-station'

// ---- on / off, per laptop and event --------------------------------------------------------
function read() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null }
}
export function stationOn(eventId) {
  const s = read()
  return !!(s && eventId && s.eventId === eventId)
}
export function setStation(eventId, on) {
  try {
    if (on) localStorage.setItem(KEY, JSON.stringify({ eventId, at: Date.now() }))
    else localStorage.removeItem(KEY)
  } catch { /* private window: on for this page only */ }
  memory = on ? eventId : null
  window.dispatchEvent(new Event(CHANGED))
}
let memory = null
export function stationEventId() {
  return read()?.eventId || memory
}
export function onStationChange(fn) {
  window.addEventListener(CHANGED, fn)
  window.addEventListener('storage', fn)
  return () => { window.removeEventListener(CHANGED, fn); window.removeEventListener('storage', fn) }
}

/** This laptop's name in the KOT log and the desk's "two Print Hubs" warning. */
export function stationName() {
  let n = null
  try { n = localStorage.getItem(NAME_KEY) } catch { /* no storage */ }
  if (!n) {
    n = 'browser-' + Math.random().toString(36).slice(2, 6)
    try { localStorage.setItem(NAME_KEY, n) } catch { /* no storage */ }
  }
  return n
}

/** The name people see for this laptop ("Desk laptop"), chosen when printing is switched on. */
export function stationLabel() {
  let n = null
  try { n = localStorage.getItem(LABEL_KEY) } catch { /* no storage */ }
  if (n) return n
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPad|iPhone/i.test(ua) ? 'iPad' : /Mac/i.test(ua) ? 'Mac' : 'This'
  return `${os} laptop ${stationName().slice(-4)}`
}
export function setStationLabel(v) {
  try { localStorage.setItem(LABEL_KEY, String(v || '').trim().slice(0, 40)) } catch { /* no storage */ }
}

/** Printers this laptop switched off by itself because they did not answer: { [kitchen id]: since } */
export function autoOffHere(eventId) {
  try { return JSON.parse(localStorage.getItem('ss_auto_off:' + eventId) || '{}') || {} } catch { return {} }
}

/** Who prints for the event: { station, label, taken_at, seen_at, active, mine } (null: unknown). */
export async function stationStatus(eventId) {
  const { data, error } = await supabase.rpc('ps_status', { p_event_id: eventId })
  if (error) return { error: /ps_status|PGRST202|42883|schema cache/i.test(`${error.code} ${error.message}`) ? 'no-sql' : error.message }
  const d = data || {}
  return d.station ? { ...d, mine: d.station === stationName() } : {}
}

/** Ask to be the event's printing laptop; an admin PIN takes it over from a working one. */
export async function takeStation(eventId, pin = null) {
  const { data, error } = await supabase.rpc('ps_take', { p_event_id: eventId, p_station: stationName(), p_label: stationLabel(), p_pin: pin })
  if (error) {
    // the database update is not there yet: printing works as before, without the lock
    if (/ps_take|PGRST202|42883|schema cache/i.test(`${error.code} ${error.message}`)) return { ok: true, noLock: true }
    return { ok: false, error: error.message }
  }
  return data || { ok: false }
}

// ---- live numbers for the screen ------------------------------------------------------------
const listeners = new Set()
export const stats = { printed: 0, failed: 0, last: null, error: null, running: false, notice: null }
function changed() { for (const f of listeners) f({ ...stats }) }
export function onStats(fn) { listeners.add(fn); fn({ ...stats }); return () => listeners.delete(fn) }

// ---- printing ---------------------------------------------------------------------------------
let escpos = null
async function kotBytes(job, printer, backup, banner) {
  if (!escpos) escpos = await import('../../printhub/escpos.mjs')
  return escpos.buildKot(job, { printer, backup, now: new Date(), banner })
}

/* v2.31: what the counter has to know about a slip that is not a fresh one, on its first line.
   "Print KOT" (or a move by hand) starts a new count: printed before and at its first try again. */
const minsOf = t => Math.floor((Date.now() - new Date(t).getTime()) / 60000)
function bannerOf(job, from) {
  if (job.kind && job.kind !== 'order') return []
  const again = !!job.printed_at && (job.print_attempts || 0) <= 1
  const m = job.created_at ? minsOf(job.created_at) : 0
  return [again && 'PRINTED AGAIN', from && 'MOVED FROM ' + String(from).toUpperCase(), (again || m >= 3) && m >= 1 && `WAITING ${m} MIN`].filter(Boolean)
}

// "192.168.0.201" + port 9100, or "192.168.0.201:9105" (port written in the IP field)
function endpoint(ip, port) {
  const t = String(ip || '').trim()
  if (!t) return null
  const m = t.match(/^(.+):(\d{1,5})$/)
  return m ? { host: m[1], port: Number(m[2]) } : { host: t, port: Number(port) || 9100 }
}
const label = ep => (ep.port === 9100 ? ep.host : `${ep.host}:${ep.port}`)

const sleep = ms => new Promise(r => setTimeout(r, ms))

// A slip takes a printer 1 to 2 seconds. v2.31: 8 s without an answer is enough to know (it was
// 15 s, twice, and the slips behind waited half a minute), and it is sent a second time only when
// the printer answers a short question first.
const SLIP_MS = 8000
const hostOf = ep => (ep.port === 9100 || ep.port === 80 ? ep.host : `${ep.host}:${ep.port}`)

async function printOn(ep, job, backup, from) {
  const banner = bannerOf(job, from)
  let bytes = await kotBytes(job, `${ep.host}:${ep.port}`, backup, banner)
  let xml = eposCommandXml(bytes)
  let r
  for (let i = 0; i < 2; i++) {
    if (i) {
      await sleep(700)
      if (!(await eposProbe(hostOf(ep), 3000))) break
      if (r.kind === 'timeout' && (job.kind || 'order') === 'order') {
        // only its answer was lost, perhaps: the counter must not serve it twice
        bytes = await kotBytes(job, `${ep.host}:${ep.port}`, backup, [...banner, 'MAYBE PRINTED TWICE'])
        xml = eposCommandXml(bytes)
      }
    }
    r = await eposSend(eposBase(ep.host, ep.port), xml, { timeoutMs: SLIP_MS })
    if (!r.ok && (r.code === 'SchemaError' || r.kind === 'notepos') && !xml.includes('<text ')) {
      // the printer did not take the raw KOT: send the same lines as plain ePOS text
      xml = eposLinesXml(escpos.decodeEscPos(bytes).lines)
      r = await eposSend(eposBase(ep.host, ep.port), xml, { timeoutMs: SLIP_MS })
    }
    if (r.ok || r.kind === 'printer') break // paper out / cover open: a second try will not help
  }
  return r
}

export function createStation({ eventId, onLog = () => {} }) {
  const hub = stationName()
  const status = new Map() // "host:port" -> last status told to the server
  const keyOf = ep => `${ep.host}:${ep.port}`

  // How each printer is doing, from its slips and the question every 10 s:
  // down = not answering (or no paper) since, up = answering without a break since, ok = last answer
  const health = new Map()
  function heard(k, ok) {
    const now = Date.now()
    const h = health.get(k) || { down: 0, up: 0, ok: 0 }
    if (ok) { h.ok = now; h.up ||= now; h.down = 0 } else { h.down ||= now; h.up = 0 }
    health.set(k, h)
  }
  const movedFrom = new Map() // KOT -> the printer it was taken from
  let stopped = false
  let busy = false
  let again = false

  async function tellStatus(ep, st) {
    const k = `${ep.host}:${ep.port}`
    if (status.get(k) === st) return
    status.set(k, st)
    const { error } = await supabase.rpc('hub_printer_status', { p_event_id: eventId, p_printer_ip: ep.host, p_printer_port: ep.port, p_status: st })
    if (error) status.delete(k)
  }

  async function printJob(job) {
    const kitchen = job.kitchen_name || 'this kitchen'
    const main = endpoint(job.target_ip, job.target_port)
    if (!main) return { ok: false, error: `No printer IP set for ${kitchen}` }
    const first = await printOn(main, job, false, movedFrom.get(job.id))
    tellStatus(main, first.status).catch(() => {})
    heard(keyOf(main), first.ok)
    if (first.ok) return { ok: true, printer: label(main) }
    // a test print must come out of the printer being tested, never the backup
    const b = job.kind === 'test' ? null : endpoint(job.backup_ip, 9100)
    if (!b || (b.host === main.host && b.port === main.port)) return { ok: false, error: first.error, dead: first.kind === 'blocked' || first.kind === 'timeout' }
    const second = await printOn(b, job, true)
    tellStatus(b, second.status).catch(() => {})
    if (second.ok) return { ok: true, printer: label(b), backup: true }
    return { ok: false, error: `${first.error}; backup: ${second.error}` }
  }

  // Like the Print Hub, say every printer's status again each minute: the desk reads that as
  // "the printing laptop is alive", and the ready check as "printer answered lately".
  let lastBeat = Date.now()
  async function heartbeat() {
    if (Date.now() - lastBeat < 60000) return
    lastBeat = Date.now()
    for (const [k, st] of [...status]) {
      const [host, port] = [k.slice(0, k.lastIndexOf(':')), Number(k.slice(k.lastIndexOf(':') + 1))]
      await supabase.rpc('hub_printer_status', { p_event_id: eventId, p_printer_ip: host, p_printer_port: port, p_status: st })
    }
  }

  // Still the event's printing laptop? Another one may have taken over with the admin PIN.
  let lastCheck = 0
  async function stillMine() {
    if (Date.now() - lastCheck < 10000) return true
    lastCheck = Date.now()
    const st = await stationStatus(eventId)
    if (st.error || !st.station || st.mine || !st.active) return true
    lose(`Printing moved to “${st.label || st.station}”. This laptop stopped printing.`)
    return false
  }
  function lose(text) {
    stats.notice = text
    changed()
    setStation(eventId, false)   // the runner stops this station
  }

  async function report(job, r) {
    const what = job.kind === 'test' ? 'Test print' : job.kind === 'cancel' ? (job.is_partial ? 'Cancel slip (some dishes)' : 'Cancel slip') : job.kot_no || 'KOT'
    await supabase.rpc('hub_report', { p_kot_id: job.id, p_ok: !!r.ok, p_error: r.ok ? null : r.error, p_hub: hub })
    if (r.ok) stats.printed++
    else stats.failed++
    stats.last = { ok: !!r.ok, text: r.ok ? `${what} · ${job.kitchen_name || ''} on ${r.printer}${r.backup ? ' (backup)' : ''}` : `${what} · ${r.error}`, at: Date.now() }
    onLog(stats.last)
    changed()
  }

  /* Operating stations (guest and captain events) and Maestro: several printers from one laptop. Each printer
     has its own queue, so a slow printer, or one that is switched off, never holds up the others.
     The printers are also asked every 10 s whether they are there: Control shows Online / Offline,
     and what failed on a printer goes out again by itself when it is back (hub_printer_status). */
  let wide = false
  const queues = new Map()    // "host:port" -> the end of its queue
  const waiting = new Map()   // "host:port" -> slips in its queue
  const mineNow = new Set()   // KOTs in a queue here (a long queue is not taken twice)
  const printedAt = new Map() // KOT -> when it came out here
  const skipped = new Set()   // delivered before their slip came out
  const deadAt = new Map()    // "host:port" -> when it last did not answer
  const misses = new Map()

  function enqueue(job) {
    if (mineNow.has(job.id)) return
    // handed out a second time (in a queue for more than 45 s) just as it was printed: not again.
    // "Print KOT" starts a new count (print_attempts 1) and does print again.
    if ((job.print_attempts || 0) > 1 && Date.now() - (printedAt.get(job.id) || 0) < 60000) {
      supabase.rpc('hub_report', { p_kot_id: job.id, p_ok: true, p_error: null, p_hub: hub }).then(() => {}, () => {})
      return
    }
    // its printer is back, but the KOT was served meanwhile (Delivered tapped): no late slip.
    // "Print KOT" on it afterwards does print.
    if (job.kind === 'order' && job.status === 'delivered' && ((job.print_attempts || 0) > 1 || !job.printed_at) && !skipped.has(job.id)) {
      skipped.add(job.id)
      supabase.from('kots').update({ print_status: 'skipped' }).eq('id', job.id).eq('status', 'delivered').then(() => {}, () => {})
      return
    }
    mineNow.add(job.id)
    const ep = endpoint(job.target_ip, job.target_port)
    const k = ep ? keyOf(ep) : '-'
    waiting.set(k, (waiting.get(k) || 0) + 1)
    const run = async () => {
      try {
        if (stopped) return   // left as it is: the next printing laptop takes it after 45 s
        // just did not answer: the rest of its queue is told at once instead of waiting for each
        const dead = job.kind !== 'test' && Date.now() - (deadAt.get(k) || 0) < 8000
        const r = dead ? { ok: false, error: `Printer ${label(ep)} did not answer`, dead: true }
          : await printJob(job).catch(e => ({ ok: false, error: String(e?.message || e) }))
        if (r.ok) { deadAt.delete(k); printedAt.set(job.id, Date.now()); movedFrom.delete(job.id) }
        else if (r.dead && !dead) deadAt.set(k, Date.now())
        await report(job, r)
        if (!r.ok) lastLook = 0   // look at the printers now: another one can take it
      } catch { /* the server did not answer: the KOT stays "printing" and is taken again */ } finally {
        mineNow.delete(job.id)
        waiting.set(k, waiting.get(k) - 1)
      }
    }
    queues.set(k, (queues.get(k) || Promise.resolve()).then(run))
  }

  /* v2.31: a printer of a station that stops answering (or is out of paper) hands its KOTs to the
     others by itself, the same as the red line's button on Live Orders: it is switched off
     (kitchens.is_active), what waits for it and all new KOTs go to the others, and after it has
     answered for half a minute without a break it is used again. Those that print the same courses
     come first. When none answers, nothing is moved: that is the network, not a printer.
     A printer switched off by hand stays off until someone switches it on. */
  const AUTO = 'ss_auto_off:' + eventId
  const autoOff = autoOffHere(eventId)
  const keepAuto = () => { try { localStorage.setItem(AUTO, JSON.stringify(autoOff)) } catch { /* no storage */ } }
  const DOWN_MS = 8000, STEADY_MS = 10000, BACK_MS = 30000
  const steady = k => { const h = health.get(k); return !!h && !h.down && !!h.up && Date.now() - h.up >= STEADY_MS && Date.now() - h.ok < 30000 }

  async function moveWaiting(p, to) {
    const { data } = await supabase.from('kots').select('id,print_status').eq('event_id', eventId).eq('kitchen_id', p.id)
      .eq('kind', 'order').eq('status', 'open').in('print_status', ['queued', 'failed']).order('created_at').limit(500)
    for (const [i, x] of (data || []).entries()) {
      movedFrom.set(x.id, p.name)
      await supabase.from('kots').update({ kitchen_id: to[i % to.length].id, print_status: 'queued', print_attempts: 0, last_error: null })
        .eq('id', x.id).eq('status', 'open').eq('print_status', x.print_status)
    }
    if (data?.length) again = true
  }

  let switching = false
  async function autoSwitch(rows) {
    if (switching || stopped) return
    switching = true
    try {
      const net = rows.filter(p => p.station_no != null && p.ep)
      for (const p of net) {
        if (!autoOff[p.id]) continue
        if (p.is_active !== false) { delete autoOff[p.id]; keepAuto(); continue }   // switched on by hand
        const h = health.get(p.k)
        if (!h?.up || Date.now() - h.up < BACK_MS) continue
        const { error } = await supabase.from('kitchens').update({ is_active: true }).eq('id', p.id)
        if (!error) { p.is_active = true; delete autoOff[p.id]; keepAuto() }
      }
      const others = p => {
        const good = net.filter(o => o !== p && o.is_active !== false && o.station_no === p.station_no && steady(o.k))
        const same = good.filter(o => JSON.stringify(o.prints ?? null) === JSON.stringify(p.prints ?? null))
        return same.length ? same : good
      }
      for (const p of net) {
        if (p.is_active === false) {
          // what was being tried on it when it was switched off
          if (autoOff[p.id] && others(p).length) await moveWaiting(p, others(p))
          continue
        }
        const h = health.get(p.k)
        if (!h?.down || Date.now() - h.down < DOWN_MS || !others(p).length) continue
        const { error } = await supabase.from('kitchens').update({ is_active: false }).eq('id', p.id)
        if (error) continue
        p.is_active = false
        autoOff[p.id] = Date.now(); keepAuto()
        await moveWaiting(p, others(p))
      }
    } catch { /* the server did not answer: again in a few seconds */ } finally { switching = false }
  }

  let lastLook = 0
  async function lookAtPrinters() {
    if (Date.now() - lastLook < 10000) return
    lastLook = Date.now()
    const { data } = await supabase.from('kitchens').select('*').eq('event_id', eventId)
    const rows = (data || []).map(p => {
      const ep = /^virtual/i.test(String(p.printer_ip || '').trim()) ? null : endpoint(p.printer_ip, p.printer_port)
      return { ...p, ep, k: ep ? keyOf(ep) : '' }
    })
    const eps = new Map()
    for (const p of rows) if (p.ep && (p.is_active !== false || autoOff[p.id])) eps.set(p.k, p.ep)
    await Promise.all([...eps].map(async ([k, ep]) => {
      if (waiting.get(k)) return                       // printing right now: its answer tells
      const r = await eposProbe(hostOf(ep), 4000)
      if (stopped || waiting.get(k)) return
      if (r) { misses.delete(k); deadAt.delete(k); heard(k, r.status !== 'paper_out'); await tellStatus(ep, r.status) }
      else {
        misses.set(k, (misses.get(k) || 0) + 1)
        if (misses.get(k) >= 2) { heard(k, false); await tellStatus(ep, 'offline') }
      }
    }))
    // Maestro kitchens have their own backup printers; only a station's printers stand in for each other
    if (!stopped) await autoSwitch(rows)
  }

  async function roundWide() {
    lookAtPrinters().catch(() => {})
    if (busy) { again = true; return }
    busy = true
    try {
      do {
        again = false
        const { data, error } = await supabase.rpc('hub_claim_kots', { p_event_id: eventId, p_hub: hub, p_limit: 12 })
        if (error) throw new Error(error.message)
        stats.error = null
        for (const job of data || []) enqueue(job)
        if ((data || []).length >= 12) again = true
      } while (again && !stopped)
    } catch (e) {
      stats.error = 'Could not reach the server: ' + (e?.message || e)
      changed()
    } finally {
      busy = false
    }
  }

  let ready = false   // the event's printing laptop is settled (takeStation below)
  async function round() {
    if (stopped || !ready) return
    if (!(await stillMine().catch(() => true)) || stopped) return
    heartbeat().catch(() => {})
    if (wide) return roundWide()
    if (busy) { again = true; return }
    busy = true
    try {
      do {
        again = false
        const { data, error } = await supabase.rpc('hub_claim_kots', { p_event_id: eventId, p_hub: hub, p_limit: 2 })
        if (error) throw new Error(error.message)
        stats.error = null
        for (const job of data || []) {
          if (stopped) return
          const r = await printJob(job).catch(e => ({ ok: false, error: String(e?.message || e) }))
          await report(job, r)
          if ((data || []).length >= 2) again = true
        }
      } while (again && !stopped)
    } catch (e) {
      stats.error = 'Could not reach the server: ' + (e?.message || e)
      changed()
    } finally {
      busy = false
    }
  }

  // A worker ticks every 1.5 s: a page's own timers are slowed down to once a minute when the
  // page has been in the background for a while, a worker's are not.
  let worker = null
  let timer = null
  try {
    const src = 'setInterval(function(){postMessage(0)},1500)'
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })))
    worker.onmessage = () => round()
  } catch {
    timer = setInterval(round, 1500)
  }
  // and new KOTs wake it at once
  let channel = null
  if (!laptopLive) try {
    channel = supabase.channel('print-station-' + eventId + '-' + Math.random().toString(36).slice(2, 7))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'kots', filter: 'event_id=eq.' + eventId }, p => {
        if (p.new && p.new.print_status === 'queued') round()
      })
      .subscribe()
  } catch { /* polling is enough */ }
  const offLive = onLive(['q:' + eventId], () => { round() })   // on the event laptop

  stats.running = true
  stats.error = null
  stats.notice = null
  changed()
  // switched on (or still on after a reload): hold the event, unless another laptop prints
  // v2.29.3: a Maestro event too has a queue per printer. One slip at a time for all kitchens
  // together made every kitchen wait for the others.
  const kind = supabase.from('events').select('*').eq('id', eventId).maybeSingle()
    .then(({ data }) => { wide = stationsOn(data?.stations) || data?.maestro === true }, () => {})
  kind.then(() => takeStation(eventId)).then(r => {
    if (stopped) return
    if (r.ok) { ready = true; round(); return }
    if (r.error) { stats.error = 'Could not reach the server: ' + r.error; changed(); ready = true; round(); return }
    lose(`Printing is on at “${r.label || r.station}”. This laptop does not print.`)
  }, () => { if (!stopped) { ready = true; round() } })

  return function stop() {
    stopped = true
    stats.running = false
    changed()
    supabase.rpc('ps_release', { p_event_id: eventId, p_station: hub }).then(() => {}, () => {})
    if (worker) worker.terminate()
    if (timer) clearInterval(timer)
    if (channel) supabase.removeChannel(channel)
    offLive()
  }
}

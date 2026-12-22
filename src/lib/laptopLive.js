/* Live changes from the event laptop (v2.24, Smart Serve Maestro).

   One open connection per page to the laptop (ws://<laptop>/__ss/live,
   localmode/lib/push.mjs). A screen names what it shows - its table, its
   kitchen, or all tables for the desk - and is told the moment the database
   changes there; only then it loads its rows again. No screen asks every few
   seconds any more, so the event Wi-Fi stays free for the taps.

   Never blind: the laptop keeps a counter per subject. After a break (Wi-Fi,
   sleeping tablet) the counters come again and whatever moved is loaded. While
   the connection is down the page asks for the same counters every 1.5 s, and
   without an answer the screens say Offline. On the cloud nothing here runs.

     const stop = onLive(['c:<event>:7:*', 'p:menu'], keys => reload(keys))
                            c:<event>:<table>:<cover>:i|k|c  dishes, KOTs, seat of one cover
     onLink(up => ...)      the laptop answers / does not answer
     liveCounters('staff')  like /__ss/rev, without asking; null when unknown
     doubtLink()            something did not get through: check now
     serverNow()            the laptop's clock: timers count from its times    */

const local = typeof window !== 'undefined' ? window.__SS_LOCAL__ : null
export const laptopLive = !!local

const RETRY_MS = [300, 700, 1500, 2500, 3000]
const SILENT_MS = 13000       // the laptop sends a sign of life every 5 s
const ASK_MS = 1500
const OFFLINE_AFTER_MS = 5000 // no answer in any way for this long: Offline

const subs = new Set()        // { keys:Set, prefixes:[], fn }
const linkSubs = new Set()
const seen = new Map()        // key -> the counter last heard
let sock = null
let open = false              // the connection is up and has answered
let started = false
let tries = 0
let lastHeard = 0             // any answer from the laptop, by connection or by asking
let lastFrame = 0
let linkUp = true
let retryTimer = null
let askTimer = null
let asking = false
let offset = 0
let subTimer = null
let lastTold = 0
let serverRun = ''

export const serverNow = () => Date.now() + offset

// the small parts every page of the app watches anyway (lib/liveRev): never asked for again
const PARTS = ['p:menu', 'p:event', 'p:staff', 'p:tables']
const wanted = () => { const s = new Set(PARTS); for (const x of subs) for (const k of x.list) s.add(k); return [...s] }

function setLink(up) {
  if (linkUp === up) return
  linkUp = up
  for (const f of [...linkSubs]) { try { f(up) } catch { /* a screen being closed */ } }
}
export function onLink(fn) { linkSubs.add(fn); return () => linkSubs.delete(fn) }

function heard(now) {
  lastHeard = Date.now()
  // the tablets' clocks are not set by the internet at a venue: count from the laptop's
  if (typeof now === 'number') {
    const o = now - Date.now()
    if (Math.abs(o - offset) > 1000) offset = Math.abs(o) < 1000 ? 0 : o
  }
  setLink(true)
}

function tell(keys) {
  if (!keys.length) return
  for (const s of [...subs]) {
    const mine = keys.filter(k => s.keys.has(k) || s.prefixes.some(p => k.startsWith(p)))
    if (mine.length) { try { s.fn(mine) } catch { /* the next change finds it */ } }
  }
}

// Counters came in: whatever is not what we knew has changed (a subject heard for the first
// time too: something may have changed between a screen's first load and this answer)
function apply(k, all = false) {
  // the laptop's server was started again (or its database was): what came before is not
  // counted there any more, so every screen loads everything once
  const run = String(Object.values(k)[0] || '').split('.')[0]
  if (run && run !== serverRun) { all = all || !!serverRun; serverRun = run }
  if (all) { for (const [key, v] of Object.entries(k)) seen.set(key, v); tell(wanted()); return }
  const moved = []
  for (const [key, v] of Object.entries(k)) {
    if (seen.get(key) !== v) { moved.push(key); seen.set(key, v) }
  }
  tell(moved)
}

function onText(text) {
  let m
  try { m = JSON.parse(text) } catch { return }
  lastFrame = Date.now()
  heard(m.hb || m.now)
  if (m.sub) { open = true; tries = 0; clearTimeout(askTimer); askTimer = null }
  if (m.k) apply(m.k, !!m.all)
}

function subscribeNow() {
  if (sock && sock.readyState === 1) { try { sock.send(JSON.stringify({ sub: wanted() })) } catch { /* closing */ } }
}

function connect() {
  clearTimeout(retryTimer); retryTimer = null
  if (sock || !subs.size) return
  let s
  try { s = new WebSocket(local.url.replace(/^http/, 'ws') + '/__ss/live') } catch { again(); return }
  sock = s
  const slow = setTimeout(() => { if (s.readyState === 0) { try { s.close() } catch { /* ignore */ } lost(s) } }, 5000)
  s.onopen = () => { clearTimeout(slow); lastFrame = Date.now(); subscribeNow() }
  s.onmessage = e => onText(e.data)
  s.onerror = () => {}
  s.onclose = () => { clearTimeout(slow); lost(s) }
}
function lost(s) {
  if (sock !== s) return
  sock = null
  open = false
  again()
}
function again() {
  if (!subs.size) return
  if (!retryTimer) retryTimer = setTimeout(connect, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)])
  if (!askTimer) askTimer = setTimeout(ask, 400)
}

// Without the connection: the same counters by an ordinary request
async function ask() {
  askTimer = null
  if (open || !subs.size) return
  if (!asking) {
    asking = true
    try {
      const ctl = new AbortController()
      const to = setTimeout(() => ctl.abort(), 4000)
      const r = await fetch('/__ss/rev?k=' + encodeURIComponent(wanted().join(',')), { cache: 'no-store', signal: ctl.signal })
      const j = r.ok ? await r.json() : null
      clearTimeout(to)
      if (j) {
        heard(j.now)
        if (j.k) { if (!open) apply(j.k) }
        // a laptop without live changes (an older kit): reload on a timer, as before
        else if (Date.now() - lastTold > 2800) { lastTold = Date.now(); tell(wanted()) }
      }
    } catch { /* no answer this time */ }
    asking = false
  }
  if (Date.now() - lastHeard > OFFLINE_AFTER_MS) setLink(false)
  if (!open && subs.size && !askTimer) askTimer = setTimeout(ask, ASK_MS)
}

/** A tap or a load did not get through: look at once whether the laptop still answers, instead of
    waiting for the connection to fall silent. */
let doubting = false
export async function doubtLink() {
  if (!local || !open || doubting) return
  doubting = true
  let ok = false
  try {
    const ctl = new AbortController()
    const to = setTimeout(() => ctl.abort(), 2500)
    ok = (await fetch('/__ss/ping', { cache: 'no-store', signal: ctl.signal })).ok
    clearTimeout(to)
  } catch { /* no answer */ }
  doubting = false
  if (ok) { heard(); return }
  if (sock) { const s = sock; try { s.close() } catch { /* ignore */ } lost(s) }
  setLink(false)
}

function start() {
  if (started) return
  started = true
  lastHeard = Date.now()
  // A Wi-Fi link can die without a word: no sign of life means a new connection
  setInterval(() => {
    if (sock && sock.readyState === 1 && Date.now() - lastFrame > SILENT_MS) { const s = sock; try { s.close() } catch { /* ignore */ } lost(s) }
  }, 2000)
  const wake = () => {
    if (document.visibilityState !== 'visible') return
    if (sock && Date.now() - lastFrame > 10000) { const s = sock; try { s.close() } catch { /* ignore */ } lost(s) }
    if (!sock) { tries = 0; clearTimeout(retryTimer); retryTimer = null; connect() }
  }
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)
}

export function onLive(keys, fn) {
  if (!local) return () => {}
  const list = [...new Set(keys.filter(Boolean))]
  const s = { list, keys: new Set(list.filter(k => !k.endsWith('*'))), prefixes: list.filter(k => k.endsWith('*')).map(k => k.slice(0, -1)), fn }
  subs.add(s)
  start()
  if (!sock) connect()
  // screens opening together ask once
  else if (!subTimer) subTimer = setTimeout(() => { subTimer = null; subscribeNow() }, 0)
  return () => { subs.delete(s) }
}

/** The connection is up: every change is told, a screen need not look by itself after a tap. */
export const liveOpen = () => open && Date.now() - lastFrame < SILENT_MS

/** One part's counter as /__ss/rev gives it, without asking, while the connection is up. */
export function liveCounters(part) {
  const k = 'p:' + part
  if (!part || !PARTS.includes(k) || !open || !seen.has(k) || Date.now() - lastFrame > SILENT_MS) return null
  return { rev: seen.get(k), parts: { [part]: seen.get(k) } }
}

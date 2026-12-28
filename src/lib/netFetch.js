/* Requests to the event laptop over a venue's Wi-Fi (v2.31).

   When the Wi-Fi drops for a few seconds, or a tablet moves from the router to an
   extender, the connections it had open are often dead without the tablet knowing. A
   request on such a connection waits until it times out (15 s here), and the browser has
   only 6 connections to the laptop: the screens' own checks filled them, every tap queued
   behind them, and the tablet looked frozen until someone switched its Wi-Fi off and on
   (which closes all connections at once). This does the same without touching the Wi-Fi:

   - a read (GET) that gets no byte for 4 s is dropped and asked again on a new connection,
     up to 3 times. A slow answer that is arriving is never cut off.
   - at most 4 reads at the same time, so 2 connections are always free for taps.
   - as soon as one request finds its connection dead, the other reads that are silent too
     are dropped and asked again.
   - the few writes that are safe to send twice (the order carries its own id, Delivered is
     a no-op the second time) are sent again after 4 s as well.

   Only on the event laptop's pages, and not on the laptop itself (localhost). On the cloud
   everything stays as it was. */

const SILENT_MS = 4000
const READ_TRIES = 3
const MAX_READS = 4
const SAFE_TWICE = /\/rest\/v1\/rpc\/(ss_place_order|ss_kot_deliver)(\?|$)/

const local = typeof window !== 'undefined' ? window.__SS_LOCAL__ : null
const onLaptopItself = typeof window !== 'undefined' && /^(localhost|127\.|\[::1\])/.test(window.location.hostname)
export const careful = !!local && !onLaptopItself

let reads = 0
const queue = []
function slot() {
  if (reads < MAX_READS) { reads++; return Promise.resolve() }
  return new Promise(r => queue.push(r))
}
function free() {
  const next = queue.shift()
  if (next) next()
  else reads--
}

const open = new Set()   // requests on their way: { ctl, heard }
let lastDead = 0

class Silent extends Error { constructor() { super('no answer from the laptop'); this.name = 'TimeoutError' } }

function callerGaveUp(signal) {
  return signal?.reason instanceof Error ? signal.reason : Object.assign(new Error('aborted'), { name: 'AbortError' })
}

// One try. Rejects with Silent when nothing arrives for SILENT_MS, or with the caller's own abort.
async function once(input, init, again) {
  const ctl = new AbortController()
  const me = { ctl, heard: Date.now(), again }
  const outer = init?.signal
  const stop = () => ctl.abort()
  if (outer) { if (outer.aborted) throw callerGaveUp(outer); outer.addEventListener('abort', stop, { once: true }) }
  let silent = false
  const watch = setInterval(() => {
    if (Date.now() - me.heard < SILENT_MS) return
    silent = true
    if (again) dropSilent(me)
    ctl.abort()
  }, 250)
  me.drop = () => { silent = true; ctl.abort() }
  open.add(me)
  try {
    const res = await fetch(input, { ...init, signal: ctl.signal })
    me.heard = Date.now()
    if (!res.body || !res.body.getReader || res.status === 204 || res.status === 304) {
      const b = res.status === 204 || res.status === 304 ? null : await res.arrayBuffer()
      return new Response(b, { status: res.status, statusText: res.statusText, headers: res.headers })
    }
    const reader = res.body.getReader()
    const parts = []
    for (;;) {
      const { done, value } = await reader.read()
      me.heard = Date.now()
      if (done) break
      parts.push(value)
    }
    return new Response(new Blob(parts), { status: res.status, statusText: res.statusText, headers: res.headers })
  } catch (e) {
    if (outer?.aborted) throw callerGaveUp(outer)
    if (silent) throw new Silent()
    throw e
  } finally {
    clearInterval(watch)
    open.delete(me)
    outer?.removeEventListener('abort', stop)
  }
}

// One connection was dead: the other reads that have been silent for a while are on dead ones too,
// and so are the unused ones the browser still keeps. Five tiny questions take those (each is closed
// after 2 s without an answer), so what is asked again gets a new connection.
function dropSilent(me) {
  if (Date.now() - lastDead < 2000) return
  lastDead = Date.now()
  for (const o of open) if (o !== me && o.again && Date.now() - o.heard > 2000) o.drop()
  for (let i = 0; i < 5; i++) {
    const c = new AbortController()
    const t = setTimeout(() => c.abort(), 2000)
    fetch('/__ss/ping?' + i, { cache: 'no-store', signal: c.signal }).then(r => r.text()).catch(() => {}).finally(() => clearTimeout(t))
  }
}

/** fetch() for the app's own requests to the laptop. */
export async function netFetch(input, init) {
  if (!careful) return fetch(input, init)
  const url = typeof input === 'string' ? input : input?.url || String(input)
  const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase()
  const read = method === 'GET' || method === 'HEAD'
  if (!read && !SAFE_TWICE.test(url)) return fetch(input, init)
  if (read) await slot()
  try {
    for (let n = 1; ; n++) {
      try {
        return await once(input, init, true)
      } catch (e) {
        // the caller stopped waiting, or this was the last try
        if (init?.signal?.aborted || n >= READ_TRIES) throw e
        // refused or unreachable (not silent): a short breath, the Wi-Fi is just coming back
        if (!(e instanceof Silent)) await new Promise(r => setTimeout(r, 400 * n))
      }
    }
  } finally {
    if (read) free()
  }
}

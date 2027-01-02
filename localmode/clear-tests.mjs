// Smart Serve Maestro - clear the test orders of the prepared event and start
// every KOT number again from 001. The event itself (menu, kitchens, printers,
// table holders, barkers, PINs, VIP guests) is not touched, and every tablet
// stays signed in.
//   node clear-tests.mjs            asks first (type CLEAR)
// Works with the Local Server running. A copy of everything cleared is kept in
// data/cleared. The same rows are removed from the cloud when there is
// internet; without internet they are remembered and removed the next time
// this is started (only those rows, never a later order).
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import pg from 'pg'
import { P, readJson, writeJson, localDbOptions, logLine, loadConfig } from './lib/common.mjs'

const say = (t = '') => console.log(t)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DIR = path.join(P.data, 'cleared')
// [table, which rows, in the order they are deleted]
const EV = 'event_id::text = $1'
const TABLES = [
  ['ms_items', EV], ['ms_firings', EV], ['kots', EV], ['ms_covers', EV],
  ['order_items', 'order_id in (select id from public.orders where event_id::text = $1)'],
  ['feedback', EV], ['orders', EV],
  ['sos_request_items', 'sos_request_id in (select id from public.sos_requests where event_id::text = $1)'],
  ['sos_requests', EV], ['contact_requests', EV], ['chat_messages', EV], ['table_carts', EV],
]

const ask = (q) => new Promise((res) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  let done = false
  rl.on('close', () => { if (!done) res('') })
  rl.question(q, (a) => { done = true; rl.close(); res(a.trim()) })
})

// ------------------------------------------------------------------- cloud
const cfg = loadConfig({ create: false })
const base = String(cfg?.cloud?.url || '').replace(/\/+$/, '') + '/rest/v1/'
const key = cfg?.cloud?.anonKey
async function cloud(method, q, body) {
  const r = await fetch(base + q, {
    method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000),
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
  })
  const t = await r.text()
  if (!r.ok) throw new Error(`HTTP ${r.status} ${t.slice(0, 160)}`)
  return t ? JSON.parse(t) : null
}
// Removes exactly these rows; rows the cloud never had are simply not found.
async function cloudRemove(ids) {
  let n = 0
  for (const [t] of TABLES) {
    const l = ids[t] || []
    for (let i = 0; i < l.length; i += 80) n += (await cloud('DELETE', `${t}?select=id&id=in.(${l.slice(i, i + 80).join(',')})`))?.length || 0
  }
  return n
}
async function finishCloud(file, { first = false } = {}) {
  const j = readJson(file)
  if (!j || j.cloudDone) return true
  try {
    let n = await cloudRemove(j.ids)
    if (first) {
      await cloud('PATCH', `kitchens?select=id&event_id=eq.${j.event.id}`, { kot_seq: 0, kot_seq_b: 0 })
      // The server sends changes every few seconds: one send may have been on
      // its way while the orders were cleared. Look again after it is finished.
      await sleep(15000)
      n += await cloudRemove(j.ids)
    }
    j.cloudDone = new Date().toISOString()
    writeJson(file, j)
    logLine('clear', `cloud: ${n} rows removed (${path.basename(file)})`)
    say(`  Cloud: ${n} test rows removed.`)
    return true
  } catch (e) {
    logLine('clear', `cloud not cleared: ${e.message}`)
    say('  Cloud: NOT cleared yet (no internet?). This is not a problem for the event.')
    say('  Start this again when there is internet: it then removes only these test orders.')
    return false
  }
}

async function main() {
  say('==========================================================')
  say(' SMART SERVE - CLEAR TEST ORDERS, START KOT NUMBERS AT 001')
  say('==========================================================')
  const snap = readJson(P.snapshot)
  const local = readJson(P.local)
  if (!snap?.events?.length || !local) { say('\nNo event is prepared on this laptop. Run "1 Prepare Event" first.'); return }

  const db = new pg.Client(localDbOptions(local))
  db.on('error', () => {})
  try { await db.connect() } catch {
    say('\nThe Local Server is not running. Start "3 Start Local Server" first, then this again.')
    return
  }
  try {
    for (const f of fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((x) => x.endsWith('.json')) : []) {
      const file = path.join(DIR, f)
      if (!readJson(file)?.cloudDone) { say('\nFinishing the cloud for an earlier clear...'); await finishCloud(file) }
    }

    let ev = snap.events[0]
    if (snap.events.length > 1) {
      say('\nEvents on this laptop:')
      snap.events.forEach((e, i) => say(`  ${i + 1})  ${e.date}  ${e.name}`))
      const n = Number(await ask('\nNumber of the event to clear (Enter = stop): '))
      ev = snap.events[n - 1]
      if (!ev) { say('\nStopped. Nothing was changed.'); return }
    }
    const one = async (sql) => (await db.query(sql, [ev.id])).rows[0]
    const have = new Set((await db.query("select table_name from information_schema.tables where table_schema = 'public'")).rows.map((r) => r.table_name))
    const list = TABLES.filter(([t]) => have.has(t))
    const k = await one(`select count(*)::int as n, count(*) filter (where status = 'open')::int as open,
      max(created_at) as last, floor(extract(epoch from now() - max(created_at)) / 60)::int as mins from public.kots where event_id::text = $1`)
    const c = await one('select count(*)::int as n from public.ms_covers where event_id::text = $1')
    say(`\n Event:  ${ev.name}  (${ev.date})`)
    say(` KOTs:   ${k.n}   (not delivered: ${k.open})`)
    say(` Guests seated: ${c.n}`)
    if (k.last) say(` Last KOT: ${k.mins < 1 ? 'less than a minute ago' : k.mins + ' minutes ago'}`)
    say('\n This removes ALL orders of this event and starts the KOT numbers at 001.')
    say(' Menu, printers, table holders, barkers and sign-ins stay as they are.')
    say(' Do this BEFORE the first real guest orders. Never during service.')
    if (k.last && k.mins < 5) say('\n !! An order came in the last 5 minutes. Make sure nobody is ordering now.')
    const a = await ask('\n Type CLEAR and press Enter (just Enter = stop): ')
    if (a.toUpperCase() !== 'CLEAR') { say('\nStopped. Nothing was changed.'); return }

    // 1. Everything in one go: either all of it is cleared or nothing.
    const saved = { at: new Date().toISOString(), event: { id: ev.id, name: ev.name, date: ev.date }, cloudDone: null, counts: {}, ids: {}, rows: {} }
    fs.mkdirSync(DIR, { recursive: true })
    const file = path.join(DIR, `cleared-${saved.at.replace(/[:.]/g, '-')}.json`)
    await db.query('begin')
    try {
      await db.query("set local lock_timeout = '10s'")
      await db.query('select id from public.kitchens where event_id::text = $1 for update', [ev.id])
      for (const [t, where] of list) {
        const r = (await db.query(`select to_jsonb(t) as j from public.${t} t where ${where}`, [ev.id])).rows.map((x) => x.j)
        saved.rows[t] = r; saved.ids[t] = r.map((x) => x.id); saved.counts[t] = r.length
      }
      saved.kitchens = (await db.query('select id, name, kot_seq, kot_seq_b from public.kitchens where event_id::text = $1', [ev.id])).rows
      writeJson(file, saved) // the copy is on the disk before anything is removed
      for (const [t, where] of list) await db.query(`delete from public.${t} where ${where}`, [ev.id])
      await db.query('update public.kitchens set kot_seq = 0, kot_seq_b = 0 where event_id::text = $1', [ev.id])
      if (have.has('kot_series')) await db.query('update public.kot_series set seq = 0 where event_id::text = $1', [ev.id])
      await db.query(`do $$ begin if to_regclass('ss_local.uploaded') is not null then
        delete from ss_local.uploaded u where u.tbl in ('table_carts') and not exists (select 1 from public.table_carts t where t.id::text = u.id); end if; end $$`)
      await db.query('commit')
    } catch (e) {
      await db.query('rollback').catch(() => {})
      fs.rmSync(file, { force: true })
      say(`\nNOT cleared, nothing was changed: ${e.message}\nTry again in a few seconds.`)
      process.exitCode = 1
      return
    }
    logLine('clear', `${ev.name}: ${JSON.stringify(saved.counts)}`)
    say(`\n  Laptop: cleared (${saved.counts.kots} KOTs, ${saved.counts.ms_covers ?? 0} guests). A copy is kept in data/cleared.`)

    // 2. The cloud's copy of the same rows.
    say('  Cloud: removing the same test orders (about 20 seconds)...')
    if (snap.mode === 'dev') say('  Cloud: not used (test mode).')
    else await finishCloud(file, { first: true })

    // 3. Look again.
    const left = await one('select count(*)::int as n from public.kots where event_id::text = $1')
    const ks = (await db.query('select prefix, barkers, kot_seq, kot_seq_b from public.kitchens where event_id::text = $1 and is_active order by sort_order', [ev.id])).rows
    const nx = (s) => String(Number(s || 0) + 1).padStart(3, '0')
    say(`\n  Next KOT numbers: ${ks.map((x) => `${x.prefix}-A ${nx(x.kot_seq)}${x.barkers > 1 ? `, ${x.prefix}-B ${nx(x.kot_seq_b)}` : ''}`).join(', ')}`)
    say(left.n ? `\n DONE, but ${left.n} new KOT(s) already came in after the clear.` : '\n DONE. The event is empty and ready for the real guests.')
  } finally { await db.end().catch(() => {}) }
}
main().catch((e) => { say('\nProblem: ' + e.message); process.exitCode = 1 })

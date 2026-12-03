// One-way upload: rows the laptop created or changed go to the cloud through
// its REST API (same anon key the app uses). Nothing is ever downloaded or
// deleted here, except carts that were cleared on the laptop.
//
// Captains, runners, categories and dishes added or changed on the laptop go
// first (the orders point at them). A name the cloud already uses for another
// captain is saved as "Captain 3 (2)"; a table / runner / dish the cloud
// already has under another id is matched to the cloud's row, and the orders
// that point at it are sent with the cloud's id. After a manual upload the
// cloud is read back and compared with the laptop, order by order.
//
// The laptop remembers, per row, a fingerprint of what the cloud already has
// (table ss_local.uploaded, filled when the event is downloaded and after
// every successful upload). Only rows whose fingerprint changed are sent, so
// running the upload again and again sends nothing new and changes nothing.
import { P, qi, readJson, writeJson, logLine } from './common.mjs'

const BATCH = 500
const EVENT = 'event_id::text = any($1::text[])'

// Upload order matters (see uploadAll). [table, filter for the prepared events]
export const UPLOAD_TABLES = [
  // Staff and menu made or changed on the laptop (a captain, runner or dish
  // added at the venue, a dish hidden): the orders below point at them.
  ['captains', EVENT],
  ['waiters', EVENT],
  ['menu_categories', EVENT],
  ['menu_items', 'category_id in (select id from public.menu_categories where event_id::text = any($1::text[]))'],
  ['tables', EVENT],
  ['orders', EVENT],
  ['order_items', 'order_id in (select id from public.orders where event_id::text = any($1::text[]))'],
  ['kots', EVENT],
  // Smart Serve Maestro (absent on events without it; skipped when missing)
  ['ms_covers', EVENT],
  ['ms_firings', EVENT],
  ['ms_items', EVENT],
  ['sos_requests', EVENT],
  ['sos_request_items', 'sos_request_id in (select id from public.sos_requests where event_id::text = any($1::text[]))'],
  ['chat_messages', EVENT],
  ['feedback', EVENT],
  ['contact_requests', EVENT],
  ['table_carts', EVENT],
]

// Tables where one row per thing is enforced besides the id (a cover is seated
// once, a table has one cart).
const NATURAL_KEYS = { ms_covers: 'event_id,table_number,cover_no', table_carts: 'event_id,table_number' }

// Rows the orders point at. One the laptop never had a fingerprint for (a kit
// older than this upload, or a row added on the laptop) is only inserted when
// the cloud lacks it, never written over the cloud's copy.
const REFERENCE = ['captains', 'waiters', 'menu_categories', 'menu_items']
// Pictures on the laptop are its own copies (/media/...): the cloud keeps its link.
const MEDIA_COLS = { menu_items: ['photo_url'], menu_categories: ['photo_url', 'image_url'] }

export const SKIPPED_NOTE = 'printed locally / not printed — uploaded from local server'

const fingerprint = 'md5(row_to_json(t)::text)'

// Which upload tables exist here, and their generated columns (never sent).
async function localInfo(db) {
  const { rows } = await db.query(`
    select c.relname as tbl, array_agg(a.attname::text) filter (where a.attgenerated = 's') as gen,
           array_agg(a.attname::text order by a.attnum) as cols,
           bool_or(a.attname = 'id') as has_id, bool_or(a.attname = 'print_status') as has_print_status
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1::text[])
     group by c.relname`, [UPLOAD_TABLES.map((t) => t[0])])
  const m = new Map()
  for (const r of rows) if (r.has_id) m.set(r.tbl, { gen: r.gen || [], cols: r.cols || [], hasPrintStatus: r.has_print_status, added: [] })
  if ((await db.query("select to_regclass('ss_local.added_columns') as r")).rows[0].r) {
    for (const r of (await db.query('select tbl, col from ss_local.added_columns')).rows) m.get(r.tbl)?.added.push(r.col)
  }
  return m
}

const dependsOnMissing = (where, info) =>
  (where.includes('public.orders') && !info.has('orders')) || (where.includes('public.sos_requests') && !info.has('sos_requests'))

// Rows of one table that the cloud does not have in this exact state.
// drop: columns never sent (generated ones, and those the cloud does not have).
// Columns this laptop added from the cloud (prepare without the database
// password) are sent only when they hold a value: an explicit null would
// override the cloud's default, or be refused where the column is NOT NULL.
async function changedRows(db, table, where, events, info, drop = info.get(table).gen) {
  const { hasPrintStatus, added } = info.get(table)
  let base = 'to_jsonb(t) - $2::text[]'
  if (added.length) {
    const list = added.map((c) => `'${c.replace(/'/g, "''")}'`).join(', ')
    base = `(to_jsonb(t) - $2::text[]) - coalesce((select array_agg(e.key) from jsonb_each(to_jsonb(t)) e
              where e.key in (${list}) and e.value = 'null'::jsonb), '{}'::text[])`
  }
  let json = base
  let extra = ''
  if (table === 'kots' && hasPrintStatus) {
    // Every KOT goes up, also one still waiting for (or stuck at) the laptop's
    // printer: those and failed ones go up as "skipped", so no Print Hub on the
    // cloud ever prints them. Holding them back (as before v2.21.1) left KOTs
    // and their orders' totals out of the cloud for good when a print never
    // finished. Once the laptop prints one, its new status is sent as usual.
    json = `case when t.print_status in ('failed', 'queued', 'printing')
                 then (${base}) || jsonb_build_object('print_status', 'skipped', 'last_error', $3::text)
                 else ${base} end`
  }
  const sql = `
    select t.id::text as id, ${fingerprint} as h, (${json})::text as j,
           exists (select 1 from ss_local.uploaded k where k.tbl = '${table}' and k.id = t.id::text) as known
      from public.${qi(table)} t
     where (${where})${extra}
       and not exists (select 1 from ss_local.uploaded u
                        where u.tbl = '${table}' and u.id = t.id::text and u.hash = ${fingerprint})`
  const params = table === 'kots' && hasPrintStatus ? [events, drop, SKIPPED_NOTE] : [events, drop]
  return (await db.query(sql, params)).rows
}

// Everything still to send, per table (used by status and before a refresh).
export async function countPending(db, events) {
  const info = await localInfo(db)
  const out = {}
  let total = 0
  for (const [table, where] of UPLOAD_TABLES) {
    if (!info.has(table) || dependsOnMissing(where, info)) continue
    const { rows } = await db.query(`
      select count(*)::int as n from public.${qi(table)} t
       where (${where}) and not exists (select 1 from ss_local.uploaded u
                                         where u.tbl = '${table}' and u.id = t.id::text and u.hash = ${fingerprint})`, [events])
    if (rows[0].n) { out[table] = rows[0].n; total += rows[0].n }
  }
  if (info.has('table_carts')) {
    const { rows } = await db.query(`select count(*)::int as n from ss_local.uploaded u
       where u.tbl = 'table_carts' and not exists (select 1 from public.table_carts t where t.id::text = u.id)`)
    if (rows[0].n) { out.table_carts_cleared = rows[0].n; total += rows[0].n }
  }
  return { total, byTable: out }
}

// After a download the laptop and the cloud hold the same rows: remember them.
export async function resetUploadedBaseline(db, events) {
  const info = await localInfo(db)
  await db.query('delete from ss_local.uploaded')
  for (const [table, where] of UPLOAD_TABLES) {
    if (!info.has(table) || dependsOnMissing(where, info)) continue
    await db.query(`insert into ss_local.uploaded (tbl, id, hash)
                    select '${table}', t.id::text, ${fingerprint} from public.${qi(table)} t where ${where}`, [events])
  }
}

async function markUploaded(db, table, rows) {
  if (!rows.length) return
  await db.query(`insert into ss_local.uploaded (tbl, id, hash)
                  select $1, x.id, x.h from unnest($2::text[], $3::text[]) as x(id, h)
                  on conflict (tbl, id) do update set hash = excluded.hash`,
  [table, rows.map((r) => r.id), rows.map((r) => r.h)])
}

class CloudApi {
  constructor(cloud) { this.base = cloud.url.replace(/\/+$/, '') + '/rest/v1/'; this.key = cloud.anonKey; this.missing = new Map() }

  // Columns of the laptop's table that the cloud's table does not have (a
  // column made only on the laptop, or one the cloud dropped). Asked by
  // selecting them all: the cloud names the first unknown one; repeat.
  // Anything unexpected = assume none missing (the rows say what is wrong).
  async missingColumns(table, cols) {
    if (this.missing.has(table)) return this.missing.get(table)
    const missing = []
    let rest = cols.slice()
    for (let i = 0; i < 60 && rest.length; i++) {
      try {
        await this.call('GET', `${table}?select=${rest.map(encodeURIComponent).join(',')}&limit=0`, undefined, undefined, 15000)
        break
      } catch (e) {
        if (e.offline) throw e
        const m = /column\s+(?:"?[\w]+"?\.)?"?([\w]+)"?\s+does not exist/i.exec(e.message || '')
        if (e.status !== 400 || !m || !rest.includes(m[1])) break
        missing.push(m[1])
        rest = rest.filter((c) => c !== m[1])
      }
    }
    this.missing.set(table, missing)
    if (missing.length) logLine('upload', `${table}: not in the cloud, not sent: ${missing.join(', ')}`)
    return missing
  }

  async call(method, pathq, body, prefer, timeoutMs = 30000) {
    let res
    try {
      res = await fetch(this.base + pathq, {
        method,
        // x-ss-upload: the cloud's KOT trigger makes no KOTs for uploaded dishes
        // (the laptop's own KOTs follow them); db/2026-11-30_upload_kots_and_kot_numbers.sql
        headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', 'x-ss-upload': '1', ...(prefer ? { Prefer: prefer } : {}) },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (e) {
      const err = new Error(`cloud not reachable (${e.name === 'TimeoutError' ? 'timed out' : e.cause?.code || e.message})`)
      err.offline = true
      throw err
    }
    if (!res.ok) {
      const full = await res.text().catch(() => '')
      const text = full.slice(0, 400)
      const err = new Error(res.status === 401 || res.status === 403
        ? 'the cloud refused the anon key - check "anonKey" in config.json'
        : `HTTP ${res.status} ${text}`)
      err.status = res.status
      try { err.body = JSON.parse(full) } catch { /* not JSON */ }
      // 400/409/422 = something wrong with these rows; anything else = stop.
      err.rowProblem = [400, 409, 422].includes(res.status)
      throw err
    }
    return method === 'GET' ? res.json() : null
  }

  // Every row of a GET, 1000 at a time (the cloud answers at most 1000 per request).
  async getAll(pathq) {
    const out = []
    for (let offset = 0; offset < 500000; offset += 1000) {
      const page = await this.call('GET', `${pathq}&order=id&limit=1000&offset=${offset}`, undefined, undefined, 60000)
      out.push(...page)
      if (page.length < 1000) break
    }
    return out
  }

  // POST rows as an upsert on id. A rejected batch is retried row by row so
  // one bad row does not hold back the others. ctx.resolve settles a row the
  // cloud refused because it already has the same thing under another id.
  async push(table, rows, mode, failed, ctx) {
    const prefer = `resolution=${mode}-duplicates,return=minimal`
    const ok = []
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH)
      try {
        await this.call('POST', `${table}?on_conflict=id`, '[' + batch.map((r) => r.j).join(',') + ']', prefer, 60000)
        ok.push(...batch)
      } catch (e) {
        if (!e.rowProblem) throw e
        for (const r of batch) {
          try {
            await this.call('POST', `${table}?on_conflict=id`, '[' + r.j + ']', prefer)
            ok.push(r)
          } catch (e2) {
            if (!e2.rowProblem) throw e2
            // The same seat or cart was also made in the cloud (under another id),
            // e.g. a cover seated there after the last refresh: merge on what it is.
            const nk = NATURAL_KEYS[table]
            if (nk && e2.status === 409 && mode === 'merge') {
              try {
                await this.call('POST', `${table}?on_conflict=${nk}`, '[' + r.j + ']', prefer)
                ok.push(r)
                continue
              } catch (e3) {
                if (!e3.rowProblem) throw e3
              }
            }
            if (ctx && (await ctx.resolve(table, r, e2, prefer))) { ok.push(r); continue }
            failed.push({ table, id: r.id, error: plainError(e2) })
          }
        }
      }
    }
    return ok
  }
}

// The cloud's words, shorter: "duplicate key ... Key (event_id, name)=(.., Captain 3) already exists."
function plainError(e) {
  const b = e.body
  if (b && typeof b === 'object') {
    if (b.code === '23503') return `points at something the cloud does not have (${b.details || b.message})`
    if (b.code === '23505') return `the cloud already has this (${b.details || b.message})`
    return [b.message, b.details].filter(Boolean).join(' - ') || e.message
  }
  return e.message
}

// Which columns of the row a unique-key refusal is about. Postgres names them
// in the details: Key (event_id, name)=(...) or Key (event_id, lower(name::text))=(...).
function conflictColumns(e, row) {
  const b = e.body
  if (e.status !== 409 || !b || b.code !== '23505') return null
  const m = /Key \((.+?)\)=\(/.exec(String(b.details || ''))
  if (!m) return null
  const cols = []
  for (const part of m[1].split(/,\s*(?![^(]*\))/)) {
    const words = part.match(/[a-z_][a-z0-9_]*/gi) || []
    const col = words.find((w) => Object.prototype.hasOwnProperty.call(row, w))
    if (!col) return null
    cols.push({ col, ci: /\blower\s*\(/i.test(part) })
  }
  return cols.length ? cols : null
}

const pgrstValue = (v) => encodeURIComponent(String(v).replace(/\*/g, ''))

// Quick "is there internet to the cloud?" check.
export async function cloudAnswers(cloud, timeoutMs = 5000) {
  try {
    await new CloudApi(cloud).call('GET', 'events?select=id&limit=1', undefined, undefined, timeoutMs)
    return true
  } catch {
    return false
  }
}

// Rows ready to send: ids the cloud knows under another id are swapped for the
// cloud's, laptop picture links (/media/...) are left out. A row the cloud
// already has as another row (matched), or one pointing at an order the cloud
// had before the switch-over, is not sent: "skip".
function prepRows(table, rows, idmap) {
  const media = MEDIA_COLS[table]
  if (!media && !idmap.size) return { go: rows, skip: [] }
  const go = []
  const skip = []
  for (const r of rows) {
    if (idmap.has(r.id)) { skip.push(r); continue }
    const o = JSON.parse(r.j)
    let drop = false
    let changed = false
    for (const [k, v] of Object.entries(o)) {
      if (typeof v !== 'string') continue
      if (k !== 'id' && idmap.has(v)) {
        const c = idmap.get(v)
        if (c === null) { drop = true; break }
        o[k] = c
        changed = true
      } else if (media?.includes(k) && v.startsWith('/media/')) {
        delete o[k]
        changed = true
      }
    }
    if (drop) skip.push(r)
    else go.push(changed ? { ...r, j: JSON.stringify(o) } : r)
  }
  return { go, skip }
}

async function loadIdMap(db) {
  await db.query('create schema if not exists ss_local')
  await db.query(`create table if not exists ss_local.idmap (
    local_id text primary key, cloud_id text, tbl text not null, why text, at timestamptz not null default now())`)
  const m = new Map()
  for (const r of (await db.query('select local_id, cloud_id from ss_local.idmap')).rows) m.set(r.local_id, r.cloud_id)
  return m
}

export async function uploadAll(db, cloud, events, { all = false, verify = false } = {}) {
  const api = new CloudApi(cloud)
  const result = { at: new Date().toISOString(), ok: false, offline: false, sent: {}, total: 0, failed: [], cleared: 0, kotSeqRaised: 0, waitingToPrint: 0, renamed: [], matched: 0, skipped: 0 }
  try {
    if (all) await db.query('delete from ss_local.uploaded') // re-send everything (technical use)
    const info = await localInfo(db)
    const has = (t) => info.has(t)
    const idmap = await loadIdMap(db)
    const skippedIds = new Set()
    const rowsOf = async (t) => {
      const where = UPLOAD_TABLES.find((x) => x[0] === t)[1]
      if (!has(t) || dependsOnMissing(where, info)) return []
      const rows = await changedRows(db, t, where, events, info)
      if (!rows.length) return rows
      // Never send a column the cloud does not have: it would refuse the whole row.
      const missing = await api.missingColumns(t, info.get(t).cols.filter((c) => !info.get(t).gen.includes(c)))
      return missing.length ? changedRows(db, t, where, events, info, [...info.get(t).gen, ...missing]) : rows
    }
    // A row refused because the cloud already has the same thing under another id.
    const ctx = {
      async resolve(table, r, e, prefer) {
        const row = JSON.parse(r.j)
        const cols = conflictColumns(e, row)
        if (!cols) return false
        // A captain is a person signing in: two different captains can't share a
        // name in the cloud, so the laptop's one is kept as "Captain 3 (2)".
        if (table === 'captains' && cols.some((c) => c.col === 'name') && row.name) {
          for (let n = 2; n <= 20; n++) {
            const name = `${row.name} (${n})`
            try {
              await api.call('POST', 'captains?on_conflict=id', JSON.stringify([{ ...row, name }]), prefer)
              result.renamed.push({ table, from: row.name, to: name })
              logLine('upload', `captains ${r.id}: "${row.name}" is taken in the cloud, saved as "${name}"`)
              return true
            } catch (e2) {
              if (!e2.rowProblem || !conflictColumns(e2, row)) { if (!e2.rowProblem) throw e2; return false }
            }
          }
          return false
        }
        // Same table number / runner / dish / order already in the cloud: use the
        // cloud's row. An order the cloud already has (placed there just before
        // the switch-over) keeps the cloud's copy; its dishes are not sent twice.
        const q = cols.map(({ col, ci }) => (row[col] === null || row[col] === undefined)
          ? `${col}=is.null` : `${col}=${ci ? 'ilike' : 'eq'}.${pgrstValue(row[col])}`).join('&')
        let found
        try { found = await api.call('GET', `${table}?select=id&${q}&limit=2`) } catch (e3) { if (e3.offline) throw e3; return false }
        if (!found?.length || found[0].id === r.id) return false
        const cloudId = table === 'orders' ? null : found[0].id
        idmap.set(r.id, cloudId)
        await db.query(`insert into ss_local.idmap (local_id, cloud_id, tbl, why) values ($1, $2, $3, $4)
                        on conflict (local_id) do update set cloud_id = excluded.cloud_id, why = excluded.why, at = now()`,
        [r.id, cloudId, table, cols.map((c) => `${c.col}=${row[c.col]}`).join(', ')])
        logLine('upload', `${table} ${r.id}: the cloud has it as ${found[0].id} (${cols.map((c) => `${c.col}=${row[c.col]}`).join(', ')})`)
        result.matched++
        return true
      },
    }
    const send = async (t, rows, mode = 'merge', mark = mode === 'merge') => {
      if (!rows.length) return
      const { go, skip } = prepRows(t, rows, idmap)
      if (skip.length) {
        await markUploaded(db, t, skip)
        for (const r of skip) skippedIds.add(t + r.id)
        result.skipped = skippedIds.size
      }
      const ok = await api.push(t, go, mode, result.failed, ctx)
      if (mark) {
        await markUploaded(db, t, ok)
        if (ok.length) { result.sent[t] = (result.sent[t] || 0) + ok.length; result.total += ok.length }
      }
    }

    // Captains, runners, categories and dishes first: orders and KOTs point at them.
    // Changed ones the cloud has: updated. New ones (or from an older kit): added
    // when the cloud lacks them, never written over the cloud's copy.
    for (const t of REFERENCE) {
      const rows = await rowsOf(t)
      await send(t, rows.filter((r) => r.known), 'merge')
      await send(t, rows.filter((r) => !r.known), 'ignore', true)
    }
    await send('tables', await rowsOf('tables'))
    // Orders: insert the new ones first (their dishes and KOTs point at them),
    // but apply status changes only after the KOTs are up to date. The cloud
    // reacts to an order turning "cancelled" by cancelling its open KOTs and
    // printing CANCEL slips; with the KOTs already uploaded as cancelled it
    // finds nothing left to do, so no slip is printed twice.
    const orders = await rowsOf('orders')
    await send('orders', orders, 'ignore')
    await send('order_items', await rowsOf('order_items'))
    await send('ms_covers', await rowsOf('ms_covers'))
    await send('ms_firings', await rowsOf('ms_firings'))
    await send('kots', await rowsOf('kots'))
    await send('ms_items', await rowsOf('ms_items'))
    await send('orders', orders, 'merge')
    for (const t of ['sos_requests', 'sos_request_items', 'chat_messages', 'feedback', 'table_carts']) await send(t, await rowsOf(t))

    // Carts are temporary: one cleared on the laptop is removed from the cloud too.
    if (has('table_carts')) {
      const gone = (await db.query(`select u.id from ss_local.uploaded u where u.tbl = 'table_carts'
                                     and not exists (select 1 from public.table_carts t where t.id::text = u.id)`)).rows.map((r) => r.id)
      for (let i = 0; i < gone.length; i += 100) {
        const ids = gone.slice(i, i + 100)
        await api.call('DELETE', `table_carts?id=in.(${ids.join(',')})`, undefined, 'return=minimal')
        await db.query("delete from ss_local.uploaded where tbl = 'table_carts' and id = any($1::text[])", [ids])
        result.cleared += ids.length
      }
    }

    // Kitchens: the cloud's next KOT number must come after the laptop's
    // (kot_seq_b is Barker B's series on Smart Serve Maestro events).
    if ((await db.query("select to_regclass('public.kitchens') as r")).rows[0].r) {
      const hasB = (await db.query("select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kitchens' and column_name = 'kot_seq_b'")).rowCount > 0
      const local = (await db.query(`select id::text as id, kot_seq${hasB ? ', kot_seq_b' : ''} from public.kitchens where event_id::text = any($1::text[])`, [events])).rows
      if (local.length) {
        const remote = await api.call('GET', `kitchens?select=id,kot_seq${hasB ? ',kot_seq_b' : ''}&event_id=in.(${events.join(',')})`)
        for (const k of local) {
          const c = remote.find((x) => x.id === k.id)
          const patch = {}
          if (c && Number(k.kot_seq) > Number(c.kot_seq)) patch.kot_seq = Number(k.kot_seq)
          if (c && hasB && Number(k.kot_seq_b) > Number(c.kot_seq_b)) patch.kot_seq_b = Number(k.kot_seq_b)
          if (Object.keys(patch).length) {
            await api.call('PATCH', `kitchens?id=eq.${k.id}`, JSON.stringify(patch), 'return=minimal')
            result.kotSeqRaised++
          }
        }
      }
    }

    // KOT numbers of guest / captain events (kot_series: IN-041, CH-042): the cloud's
    // next number must come after the laptop's, and codes made on the laptop are kept.
    // Never a reason to stop the upload (a cloud without the table answers 404).
    try {
      if ((await db.query("select to_regclass('public.kot_series') as r")).rows[0].r) {
        const local = (await db.query('select event_id::text as event_id, seq, codes from public.kot_series where event_id::text = any($1::text[])', [events])).rows
        if (local.length) {
          const remote = (await api.call('GET', `kot_series?select=event_id,seq,codes&event_id=in.(${events.join(',')})`)) || []
          for (const l of local) {
            const c = remote.find((x) => x.event_id === l.event_id)
            if (!c) {
              await api.call('POST', 'kot_series?on_conflict=event_id', JSON.stringify([{ event_id: l.event_id, seq: Number(l.seq), codes: l.codes || {} }]), 'resolution=merge-duplicates,return=minimal')
              result.kotSeqRaised++
              continue
            }
            const codes = { ...(c.codes || {}), ...(l.codes || {}) }
            const patch = {}
            if (Number(l.seq) > Number(c.seq)) patch.seq = Number(l.seq)
            if (JSON.stringify(codes) !== JSON.stringify(c.codes || {})) patch.codes = codes
            if (Object.keys(patch).length) {
              await api.call('PATCH', `kot_series?event_id=eq.${l.event_id}`, JSON.stringify(patch), 'return=minimal')
              result.kotSeqRaised++
            }
          }
        }
      }
    } catch (e) {
      if (e.offline) throw e
      logLine('upload', `kot_series: not raised this time (${e.message})`)
    }

    // Contact us details (guest tablets): last, and never a reason to stop the
    // upload - a cloud that has not had db/2026-10-29_contact_requests.sql yet
    // answers 404 for the table. They stay on the laptop and go next time.
    try {
      await send('contact_requests', await rowsOf('contact_requests'))
    } catch (e) {
      if (e.offline) throw e
      logLine('upload', `contact_requests: not sent this time (${e.message})`)
    }

    if (has('kots') && info.get('kots').hasPrintStatus) {
      result.waitingToPrint = (await db.query(`select count(*)::int as n from public.kots t where ${EVENT} and print_status in ('queued', 'printing')`, [events])).rows[0].n
    }
    result.ok = result.failed.length === 0
    if (verify) {
      try { result.verify = await verifyCloud(db, api, events, info) } catch (e) {
        if (e.offline) throw e
        result.verifyError = e.message
        logLine('upload', `check against the cloud failed: ${e.stack || e}`)
      }
    }
  } catch (e) {
    result.offline = !!e.offline
    result.error = e.message
  }
  result.pending = (await countPending(db, events).catch(() => ({ total: null }))).total
  // A new order that failed shows up in both order passes: list it once.
  const seen = new Set()
  result.failed = result.failed.filter((f) => !seen.has(f.table + f.id) && seen.add(f.table + f.id))
  result.failedCount = result.failed.length
  result.failed = result.failed.slice(0, 20)
  writeJson(P.lastUpload, result)
  logLine('upload', JSON.stringify(result))
  return result
}

// After an upload: read the event back from the cloud and compare it with the
// laptop, row by row - every order (and its status), every dish line (quantity,
// cancelled quantity) and every KOT (status). Orders only the cloud has (placed
// there before the switch-over) are counted apart and never make it "not exact".
export async function verifyCloud(db, api, events, info = null) {
  info = info || (await localInfo(db))
  const idmap = await loadIdMap(db)
  const col = (t, c) => !!info.get(t)?.cols.includes(c)
  const out = []
  for (const ev of events) {
    const acc = col('orders', 'assigned_at') ? 'assigned_at is not null' : 'false'
    const ref = col('orders', 'client_ref') ? 'client_ref' : 'null::text'
    const lo = (await db.query(`select id::text as id, status, (${acc}) as acc, ${ref} as ref from public.orders where event_id::text = $1`, [ev])).rows
    let co
    try {
      co = await api.getAll(`orders?select=id,status,assigned_at,client_ref&event_id=eq.${ev}`)
    } catch (e) {
      if (e.offline || e.status !== 400) throw e
      co = await api.getAll(`orders?select=id,status,assigned_at&event_id=eq.${ev}`)
    }
    // An order the cloud already had (same tablet order, placed there before the
    // switch-over) is kept as the cloud's copy: known by the upload, or by its ref.
    const cloudRefs = new Set(co.map((x) => x.client_ref).filter(Boolean))
    const cloudIds = new Set(co.map((x) => x.id))
    const kept = new Set(lo.filter((x) => (idmap.has(x.id) && idmap.get(x.id) === null)
      || (!cloudIds.has(x.id) && x.ref && cloudRefs.has(x.ref))).map((x) => x.id))
    const lorders = lo.filter((x) => !kept.has(x.id))
    const cq = col('order_items', 'cancelled_qty') ? 'coalesce(i.cancelled_qty, 0)' : '0'
    const li = (await db.query(`select i.id::text as id, coalesce(i.quantity, 0)::int as q, (${cq})::int as c, i.order_id::text as o
                                  from public.order_items i join public.orders o on o.id = i.order_id where o.event_id::text = $1`, [ev])).rows
      .filter((x) => !kept.has(x.o))
    const hasKots = info.has('kots')
    const lk = hasKots ? (await db.query('select id::text as id, status, order_id::text as o from public.kots where event_id::text = $1', [ev])).rows
      .filter((x) => !kept.has(x.o)) : []

    let ci
    try {
      ci = await api.getAll(`order_items?select=id,quantity,cancelled_qty,orders!inner(event_id)&orders.event_id=eq.${ev}`)
    } catch (e) {
      if (e.offline || e.status !== 400) throw e
      ci = await api.getAll(`order_items?select=id,quantity,orders!inner(event_id)&orders.event_id=eq.${ev}`)
    }
    const ck = hasKots ? await api.getAll(`kots?select=id,status&event_id=eq.${ev}`) : []

    const cO = new Map(co.map((x) => [x.id, x]))
    const cI = new Map(ci.map((x) => [x.id, x]))
    const cK = new Map(ck.map((x) => [x.id, x]))
    const blank = () => ({ orders: 0, accepted: 0, delivered: 0, cancelled: 0, open: 0, lines: 0, plates: 0, cancelledPlates: 0, kots: 0 })
    const L = blank()
    const C = blank()
    const missing = { orders: 0, items: 0, kots: 0 }
    const different = { orders: 0, items: 0, kots: 0 }
    const tally = (t, status, accepted) => {
      t.orders++
      if (accepted || status === 'delivered' || status === 'in_progress') t.accepted++
      if (status === 'delivered') t.delivered++
      else if (status === 'cancelled') t.cancelled++
      else t.open++
    }
    for (const x of lorders) {
      tally(L, x.status, x.acc)
      const c = cO.get(x.id)
      if (!c) { missing.orders++; continue }
      tally(C, c.status, !!c.assigned_at)
      if (c.status !== x.status) different.orders++
    }
    for (const x of li) {
      L.lines++; L.plates += x.q; L.cancelledPlates += x.c
      const c = cI.get(x.id)
      if (!c) { missing.items++; continue }
      const q = Number(c.quantity) || 0
      const cc = Number(c.cancelled_qty) || 0
      C.lines++; C.plates += q; C.cancelledPlates += cc
      if (q !== x.q || (c.cancelled_qty !== undefined && cc !== x.c)) different.items++
    }
    for (const x of lk) {
      L.kots++
      const c = cK.get(x.id)
      if (!c) { missing.kots++; continue }
      C.kots++
      if (c.status !== x.status) different.kots++
    }
    const localIds = new Set(lo.map((x) => x.id))
    const localKots = new Set(lk.map((x) => x.id))
    const cloudOnly = { orders: co.filter((x) => !localIds.has(x.id)).length, kots: ck.filter((x) => !localKots.has(x.id)).length }
    const exact = !Object.values(missing).some(Boolean) && !Object.values(different).some(Boolean)
    out.push({ event: ev, local: L, cloud: C, missing, different, cloudOnly, keptCloudCopy: kept.size, exact })
  }
  return out
}

export function describeUpload(r) {
  if (!r) return 'no upload yet'
  if (r.error) return r.offline ? 'cloud not reachable - will try again' : `stopped: ${r.error}`
  const parts = []
  if (r.total) parts.push(`${r.total} rows sent`)
  if (r.cleared) parts.push(`${r.cleared} carts cleared`)
  if (r.kotSeqRaised) parts.push(`KOT numbers raised in ${r.kotSeqRaised} kitchen(s)`)
  if (!parts.length) parts.push('cloud already up to date')
  if (r.renamed?.length) parts.push(`${r.renamed.length} captain name(s) already used in the cloud, saved with (2)`)
  if (r.failedCount) parts.push(`${r.failedCount} rows FAILED`)
  if (r.verify) parts.push(r.verify.every((v) => v.exact) ? 'checked: the cloud matches this laptop exactly' : 'checked: the cloud does NOT match yet')
  if (r.waitingToPrint) parts.push(`${r.waitingToPrint} KOT(s) not printed on the laptop yet (sent, never printed by the cloud)`)
  return parts.join(', ')
}

export const lastUpload = () => readJson(P.lastUpload, null)

// Live changes, pushed to the devices (v2.24, Smart Serve Maestro).
//
// Each Maestro screen keeps one connection open to this laptop (a WebSocket on
// /__ss/live, the laptop's own, nothing to do with the cloud's Realtime) and
// names what it shows: its table, its kitchen, or every table for the desk. The
// moment the database changes, the laptop tells exactly the screens concerned,
// and only those load the few rows of that one cover again. Nobody asks "anything new?" every
// few seconds any more, which is what kept the event Wi-Fi busy.
//
// What is sent is a counter per subject, never the data itself:
//   c:<event>:<table>:<cover>:i|k|c   one cover's dishes (i), KOTs (k) or seat, guest notes (c);
//                       "c:<event>:7:*" is a whole table, "c:<event>:*" every table (the desk)
//   kt:<event>          any KOT of the event (the kitchens big screen)
//   k:<kitchen>         KOTs of one kitchen
//   q:<event>           a KOT waits for the printer
//   s:<event>           help requests        b:<event>   barkers
//   ks:<event>          kitchens, printers   v:<event>   VIP guests
//   p:menu, p:event, p:staff, ...            the parts of /__ss/rev (v2.20)
// A device that was away (Wi-Fi, sleep) gets the counters again when it is back
// and sees by itself what it missed. A device that cannot open the connection
// asks /__ss/rev?k=... instead.
import crypto from 'node:crypto'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const BATCH_MS = 25          // changes of the same moment go out together
const BEAT_MS = 5000         // a sign of life, so a device notices a dead Wi-Fi link
const SILENT_MS = 45000      // a device that answers no ping for this long is gone
const MAX_CLIENTS = 400
const MAX_KEYS = 100
const MAX_MESSAGE = 32 * 1024

const frame = (opcode, payload) => {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '')
  const n = body.length
  const head = n < 126 ? Buffer.from([0x80 | opcode, n])
    : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255])
      : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | opcode; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); return h })()
  return Buffer.concat([head, body])
}

export function createPush({ base, parts }) {
  const counters = new Map()   // key -> number
  const clients = new Set()
  let waiting = new Set()
  let timer = null

  const value = (key) => {
    if (key.startsWith('p:')) return `${base}.${parts()[key.slice(2)] ?? 0}`
    return `${base}.${counters.get(key) || 0}`
  }
  // "c:<event>:7:*" stands for everything at table 7
  const matches = (client, key) => client.keys.has(key) || client.prefixes.some((p) => key.startsWith(p))
  function valuesFor(list) {
    const out = {}
    for (const k of list) {
      if (!k.endsWith('*')) { out[k] = value(k); continue }
      const p = k.slice(0, -1)
      for (const c of counters.keys()) if (c.startsWith(p)) out[c] = value(c)
    }
    return out
  }

  function send(client, obj) {
    // A device that takes nothing in (asleep, out of range) must not fill the
    // laptop's memory: it is let go and catches up when it connects again.
    if (client.socket.writableLength > 256 * 1024) { drop(client); return }
    try { client.socket.write(frame(1, JSON.stringify(obj))) } catch { drop(client) }
  }
  function drop(client) {
    if (!clients.delete(client)) return
    try { client.socket.destroy() } catch { /* gone */ }
  }

  function flush() {
    timer = null
    const keys = waiting
    waiting = new Set()
    for (const c of clients) {
      let k = null
      for (const key of keys) if (matches(c, key)) (k ||= {})[key] = value(key)
      if (k) send(c, { k })
    }
  }
  function changed(keys) {
    for (const k of keys) {
      if (!k.startsWith('p:')) counters.set(k, (counters.get(k) || 0) + 1)
      waiting.add(k)
    }
    if (waiting.size && !timer) timer = setTimeout(flush, BATCH_MS)
  }
  // Notifications were off for a while (the database restarted): everybody loads again
  function everything() {
    for (const k of counters.keys()) counters.set(k, counters.get(k) + 1)
    for (const c of clients) send(c, { all: true, k: valuesFor(c.list) })
  }

  function onMessage(client, text) {
    let m
    try { m = JSON.parse(text) } catch { return }
    if (Array.isArray(m?.sub)) {
      client.list = [...new Set(m.sub.filter((k) => typeof k === 'string' && k.length < 120))].slice(0, MAX_KEYS)
      client.keys = new Set(client.list.filter((k) => !k.endsWith('*')))
      client.prefixes = client.list.filter((k) => k.endsWith('*')).map((k) => k.slice(0, -1))
      send(client, { sub: true, now: Date.now(), k: valuesFor(client.list) })
    }
  }

  // The frames a browser sends: always masked, and small here.
  function onData(client, chunk) {
    client.seen = Date.now()
    client.buf = client.buf.length ? Buffer.concat([client.buf, chunk]) : chunk
    for (;;) {
      const b = client.buf
      if (b.length < 2) return
      const op = b[0] & 15, fin = (b[0] & 128) !== 0, masked = (b[1] & 128) !== 0
      let len = b[1] & 127, at = 2
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); at = 4 }
      else if (len === 127) { drop(client); return }
      if (!masked || len > MAX_MESSAGE) { drop(client); return }
      if (b.length < at + 4 + len) return
      const mask = b.subarray(at, at + 4)
      const data = Buffer.from(b.subarray(at + 4, at + 4 + len))
      for (let i = 0; i < len; i++) data[i] ^= mask[i & 3]
      client.buf = b.subarray(at + 4 + len)
      if (op === 8) { try { client.socket.end(frame(8, data.subarray(0, 2))) } catch { /* gone */ } clients.delete(client); return }
      if (op === 9) { try { client.socket.write(frame(10, data)) } catch { drop(client); return } continue }
      if (op === 10) continue
      client.text = (op === 0 ? client.text : '') + data.toString('utf8')
      if (client.text.length > MAX_MESSAGE) { drop(client); return }
      if (fin) { const t = client.text; client.text = ''; onMessage(client, t) }
    }
  }

  function upgrade(req, socket, head) {
    const key = req.headers['sec-websocket-key']
    if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || clients.size >= MAX_CLIENTS) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.setNoDelay(true)
    socket.setTimeout(0)
    const client = { socket, list: [], keys: new Set(), prefixes: [], buf: Buffer.alloc(0), text: '', seen: Date.now() }
    clients.add(client)
    socket.on('data', (d) => onData(client, d))
    socket.on('error', () => drop(client))
    socket.on('close', () => clients.delete(client))
    if (head?.length) onData(client, head)
  }

  const beat = setInterval(() => {
    const now = Date.now()
    for (const c of clients) {
      if (now - c.seen > SILENT_MS) { drop(c); continue }
      send(c, { hb: now })
      try { c.socket.write(frame(9, '')) } catch { drop(c) }
    }
  }, BEAT_MS)
  beat.unref?.()

  return {
    upgrade, changed, everything, valuesFor,
    count: () => clients.size,
    close() { clearInterval(beat); clearTimeout(timer); for (const c of [...clients]) drop(c) },
  }
}

/* The laptop database says which table, cover and kitchen a change belongs to (v2.24).
   Not a change: the kitchen's next KOT number, a printer that still answers, a
   kitchen screen's 30-second check-in, a slip on its way to the printer. */
export const PUSH_TRIGGERS_SQL = `
create or replace function public.ss_local_ms() returns trigger language plpgsql as $f$
declare
  n jsonb; o jsonb; r jsonb;
  quiet text[];
  v_what text := tg_table_name;
begin
  if tg_op <> 'DELETE' then n := to_jsonb(new); end if;
  if tg_op <> 'INSERT' then o := to_jsonb(old); end if;
  r := coalesce(n, o);
  if tg_table_name = 'kots' then
    if tg_op <> 'DELETE' and n->>'print_status' = 'queued' and (o is null or o->>'print_status' is distinct from 'queued') then
      perform pg_notify('ss_ms', 'queue|' || coalesce(r->>'event_id', '') || '|||');
    end if;
    -- a guest or captain order's KOT: Live Orders has its own counter
    if r->>'firing_id' is null and r->>'kind' = 'order' then return null; end if;
    if tg_op = 'UPDATE' and n->>'print_status' is distinct from 'failed' and o->>'print_status' is distinct from 'failed' then
      quiet := array['print_status', 'print_claimed_by', 'print_claimed_at', 'print_attempts', 'printed_at', 'last_error'];
    end if;
  elsif tg_table_name = 'kitchens' then
    quiet := array['kot_seq', 'kot_seq_b', 'printer_checked_at', 'printer_b_checked_at'];
  elsif tg_table_name = 'barkers' then
    if tg_op = 'UPDATE' and old.last_seen_at > now() - interval '90 seconds' then quiet := array['last_seen_at']; end if;
  end if;
  if tg_op = 'UPDATE' and quiet is not null and (n - quiet) = (o - quiet) then return null; end if;
  -- moved to another table, cover or kitchen: the old place changed too
  if tg_op = 'UPDATE' and (n->>'table_number' is distinct from o->>'table_number' or n->>'cover_no' is distinct from o->>'cover_no'
                           or n->>'kitchen_id' is distinct from o->>'kitchen_id') then
    perform pg_notify('ss_ms', concat(v_what, '|', o->>'event_id', '|', o->>'table_number', '|', o->>'cover_no', '|', o->>'kitchen_id'));
  end if;
  perform pg_notify('ss_ms', concat(v_what, '|', r->>'event_id', '|', r->>'table_number', '|', r->>'cover_no', '|', r->>'kitchen_id'));
  return null;
end $f$;
do $d$ declare t text; begin
  foreach t in array array['kots', 'ms_items', 'ms_covers', 'sos_requests', 'kitchens', 'barkers', 'ms_vip_guests'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists ss_local_ms on public.%I', t);
      execute format('create trigger ss_local_ms after insert or update or delete on public.%I for each row execute function public.ss_local_ms()', t);
    end if;
  end loop;
end $d$;`

// "kots|<event>|<table>|<cover>|<kitchen>" -> the subjects that changed
export function keysOf(payload) {
  const [what, ev, table, coverNo, kitchen] = String(payload || '').split('|')
  if (!ev && !kitchen) return []
  // a slip without a table (a test print): 0:0, the desk then loads everything
  const at = `c:${ev}:${table || 0}:${table && coverNo ? coverNo : 0}`
  switch (what) {
    case 'queue': return [`q:${ev}`]
    case 'kots': return [`${at}:k`, `kt:${ev}`, ...(kitchen ? [`k:${kitchen}`] : [])]
    case 'ms_items': return [`${at}:i`]
    case 'ms_covers': return [`${at}:c`]
    case 'sos_requests': return [`s:${ev}`]
    case 'kitchens': return [`ks:${ev}`]
    case 'barkers': return [`b:${ev}`]
    case 'ms_vip_guests': return [`v:${ev}`]
    default: return []
  }
}

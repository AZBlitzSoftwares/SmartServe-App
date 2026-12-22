// Live changes for Maestro on the event laptop: node tests/push.test.mjs
import http from 'node:http'
import assert from 'node:assert/strict'
import { createPush, keysOf } from '../localmode/lib/push.mjs'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const parts = { live: 0, menu: 3 }
const push = createPush({ base: 'b', parts: () => parts })
const server = http.createServer((q, r) => r.end('ok'))
server.on('upgrade', (req, socket, head) => push.upgrade(req, socket, head))
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `ws://127.0.0.1:${server.address().port}/`
const open = async (sub) => {
  const ws = new WebSocket(url), got = []
  ws.onmessage = (e) => got.push(JSON.parse(e.data))
  await new Promise((r) => { ws.onopen = r })
  ws.send(JSON.stringify({ sub }))
  await wait(60)
  return { ws, got }
}

// a change names its table, cover, kind and kitchen
assert.deepEqual(keysOf('kots|E|7|3|K'), ['c:E:7:3:k', 'kt:E', 'k:K'])
assert.deepEqual(keysOf('ms_items|E|7|3|K'), ['c:E:7:3:i'])
assert.deepEqual(keysOf('kots|E|||K'), ['c:E:0:0:k', 'kt:E', 'k:K'])
assert.deepEqual(keysOf('queue|E|||'), ['q:E'])
assert.deepEqual(keysOf('nonsense'), [])

const t1 = await open(['c:E:1:*', 'p:menu']), t12 = await open(['c:E:12:*']), desk = await open(['c:E:*'])
assert.equal(t1.got[0].sub, true)
assert.equal(t1.got[0].k['p:menu'], 'b.3')
assert.equal(push.count(), 3)

// only the table concerned hears of it (table 1 is not table 12), the desk hears of both
push.changed(['c:E:12:4:i'])
push.changed(['c:E:12:4:k'])
await wait(80)
assert.equal(t1.got.length, 1)
assert.deepEqual(Object.keys(t12.got[1].k), ['c:E:12:4:i', 'c:E:12:4:k'])   // the same moment: one message
assert.equal(desk.got.length, 2)

// away and back: the counters show what was missed
t12.ws.close(); await wait(40)
push.changed(['c:E:12:4:i'])
const again = await open(['c:E:12:*'])
assert.equal(again.got[0].k['c:E:12:4:i'], 'b.2')
assert.equal(push.valuesFor(['c:E:12:*'])['c:E:12:4:k'], 'b.1')

// a message longer than 125 bytes, and rubbish, do no harm
const long = await open(Array.from({ length: 60 }, (_, i) => `c:E:${i + 20}:*`))
long.ws.send('not json'); long.ws.send('{"sub":5}'); await wait(40)
push.changed(['c:E:45:1:c']); await wait(60)
assert.ok(long.got.at(-1).k['c:E:45:1:c'])

push.close(); server.close(); server.closeAllConnections()
console.log('push: all passed')
process.exit(0)

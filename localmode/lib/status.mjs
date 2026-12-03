// "status" and "upload" as seen by the operator.
import fs from 'node:fs'
import path from 'node:path'
import {
  P, UserError, loadConfig, loadLocal, readJson, writeJson, isPrepared, serverRunning, requireCloudApi,
  eventLabel, fmtDateTime, fmtAgo, isDevSnapshot, DEV_BANNER, findDataDir, useDataDir,
} from './common.mjs'
import { refuseRoot, pgBins, withPostgres, pgAnswers, connectLocal, postgrestPath, PGRST_VERSION } from './runtime.mjs'
import { uploadAll, cloudAnswers, describeUpload, lastUpload } from './upload.mjs'

export async function statusCommand() {
  let cfg = null
  try { cfg = loadConfig({ create: false }) } catch { /* unreadable: use defaults */ }
  const snap = readJson(P.snapshot, null)
  console.log("\nJANU'S SMART SERVE - LOCAL SERVER STATUS\n")
  if (!snap || !isPrepared()) {
    console.log('Nothing has been prepared on this laptop yet (run "Prepare Event").')
  } else {
    if (isDevSnapshot(snap)) {
      console.log(DEV_BANNER)
      console.log(`Test database: ${snap.standin ? 'STAND-IN structure' : `cloud structure (read only, ${fmtDateTime(snap.downloadedAt)})`} + ${(snap.dbFiles || []).map((f) => `${f.file} ${f.ok ? 'OK' : 'WITH ERRORS'}`).join(', ') || 'no ../db files'}`)
    }
    for (const e of snap.events) console.log(`Event:       ${eventLabel(e)}`)
    if (!snap.events.length) console.log('Event:       none' + (isDevSnapshot(snap) ? ' (node ss-local.mjs demo makes four demo events)' : ''))
    if (!isDevSnapshot(snap)) console.log(`Downloaded:  ${fmtDateTime(snap.downloadedAt)} (${fmtAgo(Date.now() - Date.parse(snap.downloadedAt))}, ${snap.kind === 'refresh' ? 'refresh' : 'full prepare'})`)
    const c = snap.rowCounts || {}
    console.log(`Downloaded rows: ${Object.entries(c).filter(([, n]) => n).map(([t, n]) => `${t} ${n}`).join(', ')}`)
    if (snap.kitchens?.length) console.log(`Kitchens:    ${snap.kitchens.map((k) => `${k.name} ${k.prefix}-${String(k.kot_seq).padStart(3, '0')}`).join(', ')} (last KOT at download)`)
    if (snap.media) console.log(`Media:       ${snap.media.total - snap.media.failed} of ${snap.media.total} pictures/videos on the laptop`)
    if (snap.app) console.log(`App build:   ${fmtDateTime(snap.app.builtAt)}`)
    const local = loadLocal()
    if (local?.kotJump?.snapshotAt === snap.downloadedAt) console.log(`KOT jump:    ${local.kotJump.amount ? `+${local.kotJump.amount} applied ${fmtDateTime(local.kotJump.at)}` : 'not needed (data was fresh)'}`)
    console.log(`API program: ${fs.existsSync(postgrestPath()) ? `PostgREST ${PGRST_VERSION}` : 'missing (run Prepare Event)'}`)
  }
  const h = await serverRunning(cfg)
  console.log('')
  if (h) {
    const s = h.status || {}
    const port = h.port === 80 ? '' : `:${h.port}`
    console.log(`Local server: RUNNING since ${fmtDateTime(h.startedAt)}`)
    for (const ip of h.addresses) console.log(`              http://${ip}${port}/   /waiter   /supervisor`)
    console.log(`              database ${s.pg ? 'OK' : 'DOWN'}, API ${s.api ? 'OK' : 'DOWN'}, orders ${s.orders ?? '-'}, KOTs ${s.kots ?? '-'}, waiting to print ${s.to_print ?? '-'}, print failed ${s.print_failed ?? '-'}`)
    console.log(h.dev ? '              TEST MODE: nothing is sent to the cloud' : `              not yet in the cloud: ${s.pending ?? '?'} change(s)`)
  } else {
    console.log('Local server: not running')
  }
  const u = lastUpload()
  console.log(`Last upload:  ${u ? `${fmtDateTime(u.at)} - ${describeUpload(u)}` : 'never'}`)
  console.log('')
}

// The upload's check, as a small table the operator can read (and photograph).
export function verifyLines(verify, events) {
  const L = []
  const name = (id) => { const e = events.find((x) => x.id === id); return e ? eventLabel(e) : id }
  for (const v of verify) {
    L.push('', `CHECK - the cloud against this laptop: ${name(v.event)}`)
    L.push('                         Laptop     Cloud')
    const row = (label, a, b) => L.push(`  ${label.padEnd(20)} ${String(a).padStart(8)}  ${String(b).padStart(8)}${a === b ? '' : '   <-- differs'}`)
    row('Orders received', v.local.orders, v.cloud.orders)
    row('Accepted (waiter)', v.local.accepted, v.cloud.accepted)
    row('Delivered', v.local.delivered, v.cloud.delivered)
    row('Cancelled', v.local.cancelled, v.cloud.cancelled)
    row('Still open', v.local.open, v.cloud.open)
    row('Dish lines', v.local.lines, v.cloud.lines)
    row('Plates ordered', v.local.plates, v.cloud.plates)
    row('Plates cancelled', v.local.cancelledPlates, v.cloud.cancelledPlates)
    row('KOTs', v.local.kots, v.cloud.kots)
    if (v.keptCloudCopy) L.push(`  ${v.keptCloudCopy} order(s) were already in the cloud (placed there before the switch to the laptop): the cloud's copy is kept.`)
    if (v.cloudOnly.orders) L.push(`  The cloud also has ${v.cloudOnly.orders} order(s) placed on the cloud itself (not on this laptop).`)
    if (v.exact) {
      L.push('  RESULT: the cloud matches this laptop exactly - every order, dish and KOT, with the same status.')
    } else {
      const m = v.missing
      const d = v.different
      const parts = []
      if (m.orders || m.items || m.kots) parts.push(`missing in the cloud: ${m.orders} order(s), ${m.items} dish line(s), ${m.kots} KOT(s)`)
      if (d.orders || d.items || d.kots) parts.push(`different status/quantity: ${d.orders} order(s), ${d.items} dish line(s), ${d.kots} KOT(s)`)
      L.push(`  RESULT: NOT EXACT YET - ${parts.join('; ')}.`)
      L.push('  Run "5 Upload to Cloud" again with internet. If this line stays, send the folder files/localmode/data/logs to support.')
    }
  }
  return L
}

export async function uploadCommand({ background = false, all = false, verify = false, from = null } = {}) {
  refuseRoot()
  const cfg = loadConfig()
  if (from) {
    // An older kit folder dropped on "5 Upload to Cloud": its event, this kit's upload.
    const dir = findDataDir(from)
    if (!dir) {
      throw new UserError(`No event data found in "${from}".\n` +
        'Drop the whole kit folder of the event laptop (the one with "1 Prepare Event" in it) on "5 Upload to Cloud".')
    }
    useDataDir(dir)
    if (await serverRunning(cfg)) {
      throw new UserError('A Local Server is running on this laptop. Close its window (Ctrl+C) first, then drop the folder again.')
    }
    if (!background) console.log(`\nUploading the event data of the kit folder:\n  ${dir}`)
  }
  const local = loadLocal()
  const snap = readJson(P.snapshot, null)
  if (!isPrepared() || !snap) throw new UserError('Nothing has been prepared on this laptop, so there is nothing to upload.')
  if (!isDevSnapshot(snap)) requireCloudApi(cfg)
  if (isDevSnapshot(snap)) {
    // Test orders must never reach the cloud.
    if (background) { console.log('@@RESULT ' + JSON.stringify({ at: new Date().toISOString(), ok: true, offline: false, sent: {}, total: 0, failedCount: 0, dev: true })); return 0 }
    throw new UserError('This laptop holds a TEST database (prepare --dev). Upload is switched off, so test orders never reach the cloud.\n' +
      'For a real event run "Prepare Event" (without --dev) first.')
  }
  const events = snap.events.map((e) => e.id)
  const result = (r) => { if (background) console.log('@@RESULT ' + JSON.stringify(r)); return r }

  if (background && !(await pgAnswers(local))) {
    // Started by the server: never start or stop the database from here.
    result({ at: new Date().toISOString(), ok: false, error: 'local database not running', offline: false })
    return 0
  }
  if (!background) console.log('\nUPLOAD TO CLOUD - sending what this laptop recorded to the cloud\n')
  if (!(await cloudAnswers(cfg.cloud, background ? 5000 : 15000))) {
    const r = { at: new Date().toISOString(), ok: false, offline: true, error: 'cloud not reachable', sent: {}, total: 0, failedCount: 0 }
    writeJson(P.lastUpload, { ...lastUpload(), ...r })
    result(r)
    if (background) return 0
    throw new UserError('The cloud cannot be reached (no internet?). Nothing was changed.\n' +
      'Everything stays saved on this laptop - try again when there is internet.', 1)
  }
  const pgb = await pgBins()
  const r = await withPostgres(pgb, local, async () => {
    const db = await connectLocal(local)
    try { return await uploadAll(db, cfg.cloud, events, { all, verify: verify || !background }) } finally { await db.end().catch(() => {}) }
  })
  result(r)
  if (background) return 0

  for (const e of snap.events) console.log(`Event: ${eventLabel(e)}`)
  if (r.error) {
    console.log(`\nStopped: ${r.error}`)
    if (r.total) console.log(`(${r.total} rows were sent before that; running Upload again continues from there)`)
    return 1
  }
  const sent = Object.entries(r.sent)
  if (sent.length) console.log(`\nSent: ${sent.map(([t, n]) => `${t} ${n}`).join(', ')}`)
  else if (!r.cleared && !r.kotSeqRaised) console.log('\nNothing new to send - the cloud already has everything from this laptop.')
  if (r.cleared) console.log(`Cleared carts removed from the cloud: ${r.cleared}`)
  if (r.kotSeqRaised) console.log(`KOT numbering raised in the cloud for ${r.kotSeqRaised} kitchen(s), so new cloud KOTs continue after the local ones.`)
  if (r.failedCount) {
    console.log(`\n${r.failedCount} row(s) could not be uploaded:`)
    for (const f of r.failed) console.log(`  - ${f.table} ${f.id}: ${f.error}`)
    console.log(`(details: ${path.join('data', 'logs')})`)
  }
  for (const x of r.renamed || []) console.log(`Captain "${x.from}" was already used in the cloud by someone else: saved there as "${x.to}".`)
  if (r.matched) console.log(`${r.matched} table(s), runner(s) or dish(es) were already in the cloud under another id: matched to the cloud's.`)
  if (r.waitingToPrint) console.log(`\n${r.waitingToPrint} KOT(s) had not printed on this laptop: they are in the cloud too, marked so the cloud never prints them.`)
  if (r.verify) for (const l of verifyLines(r.verify, snap.events)) console.log(l)
  else if (r.verifyError) console.log(`\nThe check against the cloud could not run (${r.verifyError}). Run "5 Upload to Cloud" again.`)
  const exact = r.verify ? r.verify.every((v) => v.exact) : !r.pending
  console.log(r.pending ? `\nStill to send: ${r.pending} change(s).`
    : exact ? '\nEverything on this laptop is now in the cloud.' : '\nThe cloud does not match this laptop yet - run "5 Upload to Cloud" again.')
  return r.failedCount || !exact ? 1 : 0
}

// USB printers of this laptop in small windows of their own (/printer).
//
// A browser prints on one printer only, without a dialog. The desk window prints on
// the first USB printer; each further one needs a small window: a browser profile that
// prints on that printer, whatever the computer's default is.
// At a station on auto-print the first printer is better in its own window too: while
// the desk window itself prints a slip, Chrome's print box covers it for about half a
// second and a tap in that moment is lost. A window of its own never disturbs the desk.
//
//   node ss-local.mjs printers            list this laptop's printers and choose one
//   node ss-local.mjs printers --list     only the list
//
// Which printer a profile prints on: Chrome and Edge remember the last printer per
// profile (printing.print_preview_sticky_settings) and with --kiosk-printing print on
// it. A new profile is started with that setting already filled in.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { spawnSync } from 'node:child_process'
import { IS_WIN, LAUNCHER, UserError, loadConfig, serverRunning } from './common.mjs'
import { CLOUD_APP, deskProfileDir, openBrowser } from './desk.mjs'

const NOT_KOT = /\b(pdf|xps|onenote|fax|anydesk|teamviewer|webex)\b/i

/** This computer's printers: [{ name, isDefault, port }]. */
export function listPrinters() {
  if (IS_WIN) {
    const ps = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; @(Get-CimInstance Win32_Printer | Select-Object Name,Default,PortName) | ConvertTo-Json -Compress'
    const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
    let l = []
    try { l = JSON.parse(String(r.stdout || '').replace(/^\uFEFF/, '').trim() || '[]') } catch { /* none */ }
    return (Array.isArray(l) ? l : [l]).filter((p) => p?.Name).map((p) => ({ name: p.Name, isDefault: !!p.Default, port: p.PortName || '' })).filter((p) => !NOT_KOT.test(p.name))
  }
  const out = (...a) => String(spawnSync(a[0], a.slice(1), { encoding: 'utf8', timeout: 15000, env: { ...process.env, LC_ALL: 'C' } }).stdout || '')
  const def = (/destination: (\S+)/.exec(out('lpstat', '-d')) || [])[1]
  const port = new Map([...out('lpstat', '-v').matchAll(/^device for (\S+?): (\S+)/gm)].map((m) => [m[1], m[2]]))
  return [...port.keys()].filter((n) => !NOT_KOT.test(n.replace(/_/g, ' '))).map((name) => ({ name, isDefault: name === def, port: port.get(name).startsWith('usb:') ? 'USB' : '' }))
}

const prefsFile = (dir) => path.join(dir, 'Default', 'Preferences')

/** The printer a browser profile prints on; null = the computer's default printer. */
export function profilePrinter(dir) {
  try {
    const p = JSON.parse(fs.readFileSync(prefsFile(dir), 'utf8'))
    return JSON.parse(p.printing.print_preview_sticky_settings.appState).recentDestinations[0].id || null
  } catch { return null }
}

/** Make a browser profile print on this printer. The browser must not be running with it. */
export function setProfilePrinter(dir, name) {
  const file = prefsFile(dir)
  let p = {}
  if (fs.existsSync(file)) p = JSON.parse(fs.readFileSync(file, 'utf8'))   // never overwrite one we cannot read
  const appState = JSON.stringify({ version: 2, recentDestinations: [{ id: name, origin: 'local', account: '', capabilities: null, displayName: name, extensionId: '', extensionName: '' }] })
  p.printing = { ...p.printing, print_preview_sticky_settings: { ...p.printing?.print_preview_sticky_settings, appState } }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(p))
}

/** Is a browser open with this profile? */
export function profileInUse(dir) {
  if (IS_WIN) {
    const f = path.join(dir, 'lockfile')
    if (!fs.existsSync(f)) return false
    try { fs.unlinkSync(f); return false } catch { return true }   // Chrome keeps it open while it runs
  }
  try {
    const pid = Number(fs.readlinkSync(path.join(dir, 'SingletonLock')).split('-').pop())
    process.kill(pid, 0)
    return true
  } catch (e) { return e?.code === 'EPERM' }
}

export const printerProfileDir = (name) => path.join(path.dirname(deskProfileDir()), 'Printer ' + name.replace(/[^\w .()-]+/g, '_').slice(0, 60).trim())

export function openPrinterWindow(name, baseUrl, cfg) {
  const dir = printerProfileDir(name)
  if (!profileInUse(dir) && profilePrinter(dir) !== name) setProfilePrinter(dir, name)
  return openBrowser(`${baseUrl}/printer?on=${encodeURIComponent(name)}`, cfg, dir, ['--window-size=620,560'])
}

export async function printersCommand({ list = false } = {}) {
  const cfg = loadConfig({ quiet: true })
  const all = listPrinters()
  if (!all.length) throw new UserError('This laptop has no printer yet. Connect the KOT printer, install its driver, then try again.')
  const desk = profilePrinter(deskProfileDir())
  const main = all.find((p) => p.name === desk)?.name || all.find((p) => p.isDefault)?.name || null
  const show = () => all.forEach((p, i) => console.log(`  ${i + 1}  ${p.name}${p.port ? `   [${p.port}]` : ''}${p.name === main ? '   <- the desk window prints here' : ''}`))
  console.log('\nPrinters on this laptop:\n')
  show()
  if (list) return
  const running = await serverRunning(cfg)
  const base = running ? `http://localhost:${running.port || cfg.port}` : String(cfg.appUrl || CLOUD_APP).replace(/\/+$/, '')
  console.log(`
Type the number of a KOT printer: it gets a small window of its own.
(Another printer: run this again. To make the DESK window print on another
printer, type D and its number, for example D1.)
`)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    for (;;) {
      const a = (await rl.question('Number: ')).trim()
      if (!a) return
      const m = /^(d)?\s*(\d+)$/i.exec(a)
      const p = m && all[Number(m[2]) - 1]
      if (!p) { console.log(`Please type a number from 1 to ${all.length}.`); continue }
      if (m[1]) {
        if (profileInUse(deskProfileDir())) { console.log('The desk window is open. Close it first, then type it again.'); continue }
        setProfilePrinter(deskProfileDir(), p.name)
        console.log(`\nThe desk window now prints on "${p.name}". Open it with "${LAUNCHER.desk}".`)
        return
      }
      const r = openPrinterWindow(p.name, base, cfg)
      if (!r.ok) throw new UserError(r.reason)
      console.log(`\nA window for "${p.name}" is open (${running ? 'the Local Server on this laptop' : 'the cloud'}).`)
      console.log('In that window: tap which KOT printer it is, then Test print. Keep it open.')
      return
    }
  } finally { rl.close() }
}

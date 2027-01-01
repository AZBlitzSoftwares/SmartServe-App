/* What this tablet is for: orders (guest or captain), the kitchen (barker) or
   the host and managers. One app (the Median APK) for every tablet: it always
   opens the first page, and a tablet set to Kitchen or Host goes on to its own
   page from there, before anything is drawn.

   Set in the tablet tools (⚙ Device › PIN › Use this tablet for), kept in
   ss_device_use on this device: 'orders' | 'kitchen' | 'host'. Nothing saved =
   orders, as before. "Reset this tablet" keeps it: a kitchen tablet stays one.

   The cloud address and the event laptop each keep their own copy (see
   serverSwitch.js). The app starts on the cloud address, so on the laptop a
   choice made there wins over the page the cloud address sent along. */
import { isLaptopOrigin } from './serverSwitch'

const KEY = 'ss_device_use'
export const DEVICE_USES = {
  orders: { path: '/', label: 'Orders', sub: 'Guest or captain', mode: null },
  kitchen: { path: '/kitchen', label: 'Kitchen', sub: 'Barker', mode: 'Kitchen tablet (barker)' },
  host: { path: '/host', label: 'Host', sub: 'Host or manager', mode: 'Host or manager tablet' },
}

function saved() {
  try { const v = localStorage.getItem(KEY); return DEVICE_USES[v] ? v : null } catch { return null }
}

/** The use of the page that is open now. */
export function deviceUse() {
  const p = typeof window === 'undefined' ? '/' : window.location.pathname
  return /^\/kitchen\/?$/.test(p) ? 'kitchen' : /^\/host\/?$/.test(p) ? 'host' : 'orders'
}

/** Save the choice and open its page. */
export function setDeviceUse(use) {
  if (!DEVICE_USES[use]) return
  try { localStorage.setItem(KEY, use) } catch { /* storage blocked: this start only */ }
  window.location.replace(DEVICE_USES[use].path)
}

/* main.jsx, before the app draws (and, on the cloud address, before it leaves
   for the laptop, so the laptop opens on the right page too). fromCloud: this
   laptop page was opened by the app on its way from the cloud address. */
export function openAtDeviceUse({ fromCloud = false } = {}) {
  try {
    const use = saved()
    if (!use) return
    const here = deviceUse()
    const atStart = window.location.pathname === '/'
    if (here === use || !(atStart || (fromCloud && isLaptopOrigin() && here !== 'orders'))) return
    window.history.replaceState(window.history.state, '', DEVICE_USES[use].path + window.location.search + window.location.hash)
  } catch { /* an odd address is no reason not to start */ }
}

/* A full-evening screen on a tablet: the kitchen (barker), the host and the
   managers. Three things, the same as the order tablets have (GuestApp.jsx):

   - Back never leaves the app. Each tap keeps ten spare entries in the page
     history, so Android's Back only steps through those, in the APK as well
     as in Chrome. Entries are added only during a tap: one added at any other
     time makes the browser skip them all (see the history sentinel in
     GuestApp.jsx). onBack closes whatever is open on top, if anything.
   - In a browser on a touch screen: full screen, no address bar
     (kioskScreen.js). In the APK the page fills the screen already.
   - The screen stays on. The browser's wake lock works on https only, so on
     the event laptop's http page the APK is asked to do it.                */
import { useEffect, useRef } from 'react'
import { installKioskScreen } from './kioskScreen'
import { inMedianApp } from './medianLinks'

const DEPTH = 10
const TAPS = ['pointerdown', 'touchstart', 'mousedown', 'click', 'keydown']

function installBackGuard(onBack) {
  const base = window.location.pathname + window.location.search
  const depth = () => { const m = /^#g(\d+)$/.exec(window.location.hash); return m ? parseInt(m[1], 10) : 0 }
  // after a reload: never carry on part-way up an old chain
  if (depth()) { try { window.history.replaceState({}, '', base) } catch { /* ignore */ } }
  const tapping = () => {
    try { const ua = navigator.userActivation; if (ua && typeof ua.isActive === 'boolean') return ua.isActive } catch { /* old browser */ }
    return true
  }
  const topUp = () => {
    if (!tapping()) return
    for (let d = depth() + 1; d <= DEPTH; d++) {
      try { window.history.pushState({ ssGuard: true, d }, '', base + '#g' + d) } catch { break }
    }
  }
  TAPS.forEach(t => document.addEventListener(t, topUp, true))
  window.addEventListener('popstate', onBack)
  return () => {
    TAPS.forEach(t => document.removeEventListener(t, topUp, true))
    window.removeEventListener('popstate', onBack)
  }
}

function keepScreenOn() {
  let lock = null
  let alive = true
  const take = async () => {
    if (!alive || document.visibilityState !== 'visible') return
    // the APK (Median's JavaScript Bridge: median.screen.keepScreenOn)
    try { if (inMedianApp()) window.JSBridge?.postMessage('median://screen/keepScreenOn') } catch { /* old app */ }
    try { if (navigator.wakeLock) lock = await navigator.wakeLock.request('screen') } catch { /* not allowed here */ }
  }
  take()
  document.addEventListener('visibilitychange', take)
  return () => { alive = false; document.removeEventListener('visibilitychange', take); try { lock?.release() } catch { /* gone */ } }
}

/** on: false leaves the page as an ordinary one (the desk). */
export function useAppScreen(onBack, on = true) {
  const back = useRef(onBack)
  useEffect(() => { back.current = onBack })
  useEffect(() => {
    if (!on) return undefined
    const go = () => { try { back.current?.() } catch { /* nothing to close */ } }
    const stops = [installBackGuard(go), installKioskScreen({ onBack: go }), keepScreenOn()]
    return () => stops.forEach(f => f())
  }, [on])
}

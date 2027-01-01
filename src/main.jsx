import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './lib/langFonts.css'
import App from './App.jsx'
import LaptopServerAsk from './components/guest/LaptopServerAsk.jsx'
import { startupServerCheck, isLaptopOrigin, goToSavedLaptop, getSavedLaptop } from './lib/serverSwitch'
import { movedLaptopBase } from './lib/laptopFinder'
import { keepLaptopInApp } from './lib/medianLinks'
import { startLaptopWatch } from './lib/laptopWatch'
import { openAtDeviceUse } from './lib/deviceUse'

// Tablets: the on-screen keyboard must never cover the field being typed in.
// index.html asks the browser to shrink the page above the keyboard
// (interactive-widget=resizes-content); where a browser or app wrapper only
// lays the keyboard over the page, --kb carries its height so full-screen
// views (captain tablet) end above it. Either way the field is brought into
// view once the keyboard is up.
;(function keepTypingVisible() {
  const vv = window.visualViewport
  const html = document.documentElement
  const reveal = () => {
    const el = document.activeElement
    if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || /^(checkbox|radio|button|submit)$/.test(el.type)) return
    const r = el.getBoundingClientRect()
    const h = vv ? vv.height : window.innerHeight
    if (r.top < 0 || r.bottom > h - 8) { try { el.scrollIntoView({ block: 'center' }) } catch { /* old browser */ } }
  }
  const update = () => {
    const kb = vv ? Math.max(0, Math.round(window.innerHeight - vv.height)) : 0
    html.style.setProperty('--kb', kb > 120 ? kb + 'px' : '0px')
    setTimeout(reveal, 60)
  }
  if (vv) vv.addEventListener('resize', update)
  window.addEventListener('focusin', () => { setTimeout(reveal, 350); setTimeout(reveal, 800) })
  update()
})()

// The tablet app (APK) must open the event laptop inside the app, not in its
// in-app browser: set its link rules first (src/lib/medianLinks.js).
if (keepLaptopInApp()) {
  window.__ssLinkRulesAt = Date.now()
  // serverSwitch.js sends them once more just before leaving for the laptop
  window.__ssSendLinkRules = keepLaptopInApp
}

// Before anything is drawn: a device set to the event laptop goes there now
// (the APK always opens the cloud address). See src/lib/serverSwitch.js.
// A tablet set to Kitchen or Host opens on its own page (src/lib/deviceUse.js):
// on the cloud address before it may leave for the laptop, on the laptop once
// what the address brought along has been taken in.
const fromCloud = isLaptopOrigin() && /[?&]ss_via=cloud\b/.test(window.location.search)
if (!isLaptopOrigin()) openAtDeviceUse()
const server = startupServerCheck()
if (isLaptopOrigin()) openAtDeviceUse({ fromCloud })

// Going to the saved laptop: first a quick question to the cloud, in case the
// laptop of this event has a new address (no internet: straight on, at most
// 1.5 s later).
if (server === 'go') {
  movedLaptopBase(getSavedLaptop()?.base).catch(() => null).then(moved => goToSavedLaptop(moved))
}

if (server !== 'redirect' && server !== 'go') {
  const root = createRoot(document.getElementById('root'))
  const renderApp = () => root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
  if (server === 'ask') root.render(<LaptopServerAsk onUseCloud={renderApp} />)
  else renderApp()
  // On the laptop: follow it if its address changes (src/lib/laptopWatch.js).
  if (isLaptopOrigin()) startLaptopWatch()
}

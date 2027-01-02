import { useState, useEffect, useRef, Suspense } from 'react'
import PrintStationRunner from '../components/supervisor/PrintStation'
import { AutoAssignRunner } from '../components/supervisor/AutoAssign'
import { StationPrintRunner } from '../components/supervisor/StationPrint'
import { supabase } from '../lib/supabase'
import SupervisorLogin from '../components/supervisor/SupervisorLogin'
import KOTDashboard from '../components/supervisor/KOTDashboard'
import KitchenBoard from '../components/supervisor/KitchenBoard'
import SOSRequests, { useSOSAlert } from '../components/supervisor/SOSRequests'
import MenuManager from '../components/supervisor/MenuManager'
import ReportsDashboard from '../components/supervisor/ReportsDashboard'
import EventManager from '../components/supervisor/EventManager'
import TableManager from '../components/supervisor/TableManager'
import FeedbackReport from '../components/supervisor/FeedbackReport'
import SupervisorChat from '../components/supervisor/SupervisorChat'
import { playChatChime, unlockChime } from '../lib/chime'
import { armOrderBeep, playOrderBeep } from '../lib/orderBeep'
import { lazyPage } from '../lib/lazyPage'
import { setUnsavedCheck } from '../lib/appUpdate'
import { serviceDates } from '../components/guest/deviceEntry'
import { useAppScreen } from '../lib/appScreen'
// ss-maestro: course-firing events get their own desk and reports, loaded only when used
const ControlDesk = lazyPage(() => import('../maestro/ControlDesk'), 'controldesk')
const MaestroReports = lazyPage(() => import('../maestro/MaestroReports'), 'msreports')
const BigScreen = lazyPage(() => import('../maestro/BigScreen'), 'bigscreen')

// View-only screens (Control Desk screen, Kitchens screen, Host screen) and the Delivery screen: signed in once, they stay
// signed in on that TV or monitor after a reload or a power cut, until signed out with their PIN
const SCREEN_ROLES = ['screen_desk', 'screen_kitchens', 'screen_host', 'screen_deliver']
const SCREEN_KEY = 'ss_big_screen'
function savedScreen() {
  try { const s = JSON.parse(localStorage.getItem(SCREEN_KEY) || 'null'); return s && SCREEN_ROLES.includes(s.role) ? s : null } catch { return null }
}


// ─── Event Status Helper ───────────────────────────────────────────────────
// Compares event date (YYYY-MM-DD) to today in local timezone
function eventStatus(dateStr) {
  if (!dateStr) return 'planned'
  const today = new Date()
  const todayStr = today.getFullYear()+'-'+String(today.getMonth()+1).padStart(2,'0')+'-'+String(today.getDate()).padStart(2,'0')
  if (dateStr > todayStr) return 'planned'
  if (dateStr === todayStr) return 'active'
  return 'completed'
}
function statusLabel(s) { return { planned:'Planned', active:'Active', completed:'Completed' }[s]||'Unknown' }
function statusColor(s) { return { planned:'#2563EB', active:'#16A34A', completed:'#6B7280' }[s]||'#999' }
function statusBg(s)    { return { planned:'#EFF6FF', active:'#DCFCE7', completed:'#F3F4F6' }[s]||'#F3F4F6' }
function statusEmoji(s) { return { planned:'🔵', active:'🟢', completed:'⚫' }[s]||'⚪' }
// ──────────────────────────────────────────────────────────────────────────

const TYPE_LABELS = { help:'Help Request', sos:'Call Waiter', call_waiter:'Call Waiter', clean_table:'Clean Table', extra_cutlery:'Extra Cutlery', water_refill:'Water Refill' }
const TYPE_EMOJI  = { help:'\u{1F514}', sos:'🆘', clean_table:'🧹', extra_cutlery:'🍴', water_refill:'💧' }

/* screensOnly (/host): the host's and managers' tablet. Only the view-only sign-ins work
   there; the desk's and the admin's do not. */
export default function SupervisorApp({ screensOnly = false }) {
  const [authed, setAuthed] = useState(() => !!savedScreen())
  // A new version never reloads the desk by itself: it would land on the sign-in
  // screen. The Update button at the top is there when the operator is ready.
  useEffect(() => { setUnsavedCheck(() => authed); return () => setUnsavedCheck(null) }, [authed])
  const [currentUser, setCurrentUser] = useState(() => savedScreen())
  const isScreen = SCREEN_ROLES.includes(currentUser?.role)
  const screenBack = useRef(null)
  useAppScreen(() => screenBack.current?.(), screensOnly || isScreen)
  const [chosenTab, setActiveTab] = useState('kot')
  const [deskView, setDeskView] = useState('desk')   // ss-maestro: Control Desk or printer board
  const [eventData, setEventData] = useState(null)
  const eventManuallySet = useRef(false) // true once user or initial load sets event
  const [allEvents, setAllEvents] = useState([])
  const [orderCount, setOrderCount] = useState(0)
  const [sosCount, setSosCount] = useState(0)
  const [showEventPicker, setShowEventPicker] = useState(false)
  const [pickerStatus, setPickerStatus] = useState('active')
  // Captain chat. Open is the panel, shut is the pill it lives in - the
  // pill is also how it is opened, so there is no separate closed state.
  const [chatOpen, setChatOpen] = useState(false)
  const [chatUnread, setChatUnread] = useState(0)
  // Which thread a new message should open. A nonce rather than a plain id,
  // so a second message from the same captain reopens their thread too.
  const [chatFocus, setChatFocus] = useState(null)
  // Read inside the poll, which would otherwise close over a stale value and
  // reopen the panel every few seconds.
  const chatOpenRef = useRef(false)

  useEffect(() => { chatOpenRef.current = chatOpen }, [chatOpen])

  // Audio is blocked until the page has had a real user gesture. Arming on
  // the first interaction of any kind means logging in is usually enough,
  // and the chime works from the first message rather than the second.
  useEffect(() => unlockChime(), [])

  // SOS alert hook — runs regardless of which tab is active
  const { openRequests, newAlert, clearAlert } = useSOSAlert(eventData)
  // New orders: a beep, no banner (the Live Orders card itself flashes NEW ORDER). On the
  // Live Orders tab the board beeps; on any other tab this beeps.
  const onOrdersTab = useRef(false)
  useEffect(() => { armOrderBeep() }, [])
  useEffect(() => { onOrdersTab.current = chosenTab === 'kot' }, [chosenTab])
  const prevOrderCount = useRef(-1)

  useEffect(() => {
    setSosCount(openRequests.length)
  }, [openRequests])

  // Order alert — fires when a new order arrives (tracks by latest order ID)
  const lastSeenOrderId = useRef(null)
  const initialLoad = useRef(true)

  useEffect(() => {
    if (!eventData) return

    async function checkOrders() {
      const { data } = await supabase.from('orders')
        .select('id, created_at, status, tables(table_number)')
        .eq('event_id', eventData.id)
        .in('status', ['pending', 'placed'])
        .order('created_at', { ascending: false })
        .limit(1)

      const latest = data?.[0]
      if (!latest) return

      if (initialLoad.current) {
        lastSeenOrderId.current = latest.id
        initialLoad.current = false
        return
      }

      if (latest.id !== lastSeenOrderId.current) {
        lastSeenOrderId.current = latest.id
        if (!onOrdersTab.current) playOrderBeep()
      }
    }

    checkOrders()
    const interval = setInterval(checkOrders, 3000)
    return () => {
      clearInterval(interval)
      initialLoad.current = true
      lastSeenOrderId.current = null
    }
  }, [eventData])

  /* Unread captain messages.

     Polled whether or not the panel is open, because the badge and the
     banner are the entire point while it is shut. The panel marks a thread
     read as it is read, so answering one captain does not silence another. */
  // The id of the newest message the panel has already opened for. Keyed to
  // the message rather than to the poll, so minimising does not make the
  // panel spring straight back, but the next message opens it again.
  const chatPoppedRef = useRef(null)
  useEffect(() => {
    // Smart Serve Maestro captains have no chat (their tablet is for orders only)
    if (!authed || !eventData?.id || eventData?.maestro) return
    chatPoppedRef.current = null
    let stop = false
    async function pollCaptainChat() {
      try {
        const { data } = await supabase.from('chat_messages')
          .select('id, body, sender_name, captain_id, created_at')
          .eq('event_id', eventData.id)
          .eq('sender', 'captain')
          .eq('read_by_supervisor', false)
          .order('created_at', { ascending: false })
        if (stop) return
        const list = data || []
        setChatUnread(list.length)
        const newest = list[0] || null
        /* ss-no-priming-70. There was a first pass here that recorded the
           newest message and fired for nothing, so that opening the laptop
           did not replay the afternoon.

           It was wrong. A message still sitting unread when the page loads -
           or when it is refreshed in the middle of service, which happens
           every time anything is deployed - is exactly as urgent as one
           that lands a second later. Swallowing it meant a captain could
           be waiting on an answer that the supervisor was never told about.

           Read messages are already excluded by the query, so there is
           nothing here to replay: if it is in this list, nobody has
           answered it yet. */
        if (newest && newest.id !== chatPoppedRef.current) {
          chatPoppedRef.current = newest.id
          /* The panel itself is the notification.

             A banner across the top pushed the whole board down, and it
             stacked underneath the new-order banner - which had to be
             dismissed before the message was even visible. The panel is
             already where the answer gets typed, so opening it costs a
             click less and no vertical space at all.

             Already open on another captain's thread means the supervisor
             is mid-reply. That is not yanked away; the chime sounds and
             the unread badge carries it instead. */
          if (!chatOpenRef.current) {
            setChatOpen(true)
            setChatFocus({ captainId: newest.captain_id, nonce: Date.now() })
          }
          playChatChime()
        }
        if (!newest) chatPoppedRef.current = null
      } catch (e) { /* the next poll covers it */ }
    }
    pollCaptainChat()
    const t = setInterval(pollCaptainChat, 3000)
    return () => { stop = true; clearInterval(t) }
  }, [authed, eventData?.id, eventData?.maestro])

  useEffect(() => {
    if (!authed) return
    // Suppress browser back button in supervisor kiosk mode. The view-only screens have their
    // own guard (useAppScreen): an entry added here, outside a tap, would spoil it.
    const handlePop = () => window.history.pushState({ kiosk: true }, '')
    if (!isScreen) {
      window.history.pushState({ kiosk: true }, '')
      window.addEventListener('popstate', handlePop)
    }
    loadEvents(true) // first load — auto-select event
    // Silent poll every 30s — only refreshes event list, never changes selected event
    const poll = setInterval(() => loadEvents(false), 30000)
    return () => { clearInterval(poll); window.removeEventListener('popstate', handlePop) }
  }, [authed]) // eslint-disable-line react-hooks/exhaustive-deps

  async function loadEvents(isFirstLoad = false) {
    const { data } = await supabase.from('events').select('*').order('created_at', { ascending:false })
    const evs = data || []
    setAllEvents(evs)

    // Only auto-select event on first load — never override manual selection
    if (!isFirstLoad || eventManuallySet.current) return

    // A supervisor is pinned to their own event and never falls through to
    // the admin branch. That fall-through was the bug: assignedEvent was
    // never set, so every supervisor silently landed on the newest event
    // on the system instead of their own.
    if (currentUser?.role === 'supervisor') {
      const assigned = currentUser.assignedEvent
        || evs.find(e => e.id === currentUser.event_id)
        || null
      if (assigned) {
        setEventData(assigned)
        eventManuallySet.current = true
      } else {
        // Better a clear dead end than someone else's event, where every
        // order they touch belongs to the wrong function.
        alert('Your assigned event could not be found.\n\nAsk the admin to check your account before the event starts.')
      }
      return
    }

    // Admin: today's active event on first load, otherwise the newest
    // after midnight (until 6 am) last night's event is still the one being served
    const todayActive = evs.find(e => eventStatus(e.date) === 'active') || evs.find(e => serviceDates().includes(e.date))
    if (todayActive) { setEventData(todayActive); eventManuallySet.current = true }
    else if (evs.length) { setEventData(evs[0]); eventManuallySet.current = true }
  }

  const feedbackTab = !eventData || eventData.service_mode !== 'captain'
  // a station's own login: its orders and the menu (sold out); the rest is the main desk's
  const stationLogin = currentUser?.station || 0
  // Feedback was open and the desk switched to a captain event: show its first tab instead
  const activeTab = (chosenTab === 'feedback' && !feedbackTab) || (stationLogin && !['kot', 'menu'].includes(chosenTab)) ? 'kot' : chosenTab
  if (!authed) return <SupervisorLogin screensOnly={screensOnly} onLogin={(user) => {
    if (SCREEN_ROLES.includes(user?.role)) { try { localStorage.setItem(SCREEN_KEY, JSON.stringify(user)) } catch { /* private mode */ } }
    // another desk signs in on the same page: open its own event, not the one still open from before
    if (user?.role === 'supervisor' && user.event_id !== eventData?.id) { eventManuallySet.current = false; setEventData(null) }
    setCurrentUser(user); setAuthed(true)
  }} />
  if (SCREEN_ROLES.includes(currentUser?.role)) return (
    <Suspense fallback={<div style={{ padding:40, textAlign:'center', color:'#888' }}>Loading…</div>}>
      <BigScreen user={currentUser} event={currentUser.assignedEvent} backRef={screenBack}
        onSignOut={() => { try { localStorage.removeItem(SCREEN_KEY) } catch { /* private mode */ } setCurrentUser(null); setAuthed(false) }} />
    </Suspense>
  )

  const isAdmin = currentUser?.role === 'admin'

  const TABS = [
    eventData?.maestro
      ? { id:'kot', label:'Control Desk', emoji:'🎼', badge:0 }
      : { id:'kot',     label:'Orders',   emoji:'🎫', badge:orderCount },
    { id:'menu',    label:'Menu',     emoji:'📋', badge:0 },
    { id:'reports', label:'Reports',  emoji:'📊', badge:0 },
    // Guests give feedback on their own tablet only at guest self-service events
    ...(feedbackTab ? [{ id:'feedback', label:'Feedback', emoji:'⭐', badge:0 }] : []),
    // Supervisors get table release here rather than through Events,
    // which would also expose every other event and staff deletion.
    { id:'tables',  label:'Control',  emoji:'🎛️', badge:0 },
    ...(isAdmin ? [{ id:'events', label:'Events', emoji:'📅', badge:0 }] : []),
  ].filter(t => !stationLogin || ['kot', 'menu'].includes(t.id))

  return (
    <div style={{ minHeight:'100vh', background:'var(--bg)', paddingBottom:110 }}>

      {/* ss-pill-clearance-77. The Captains pill is position:fixed in the
          bottom right, so it sat on top of whatever happened to be the last
          thing on the page - at a live event that was the Mobile field of
          ADD A WAITER, and the field simply could not be reached.

          The space is reserved here rather than by moving the pill, which
          fixes every tab at once: Control, Menu, Reports and Events all
          have something at the bottom of a long page, and all of them
          would have hit this sooner or later. */}

      {/* ss-chat-alert-removed-69 - the chat panel opens itself now, with a
          chime. The banner it replaced cost 72px of board height and queued
          up behind the new-order banner, so an urgent message could be
          sitting underneath something the supervisor had to close first. */}

      {/* ── FLOATING SOS ALERT — shows on top of everything ── */}
      {newAlert && (
        <>
          <style>{`
            @keyframes sosFlash { 0%,100%{opacity:1;transform:scale(1)} 50%{opacity:0.85;transform:scale(1.02)} }
            .sos-alert { animation: sosFlash 0.6s ease-in-out 5 }
          `}</style>
          <div className="sos-alert" style={{
            position:'fixed', top:0, left:0, right:0, zIndex:9999,
            background:'#DC2626', padding:'16px 20px',
            display:'flex', alignItems:'center', gap:14, boxShadow:'0 4px 24px rgba(220,38,38,0.6)'
          }}>
            <span style={{ fontSize:36 }}>{TYPE_EMOJI[newAlert.request_type]||'🆘'}</span>
            <div style={{ flex:1 }}>
              <div style={{ color:'#fff', fontWeight:800, fontSize:16 }}>
                🚨 New Request: {TYPE_LABELS[newAlert.request_type]||newAlert.request_type}
              </div>
              <div style={{ color:'rgba(255,255,255,0.85)', fontSize:13, marginTop:2 }}>
                Table {newAlert.tables?.table_number ?? newAlert.table_number ?? '?'} · {new Date(newAlert.created_at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}
              </div>
            </div>
            {/* Done closes the request for everyone (the managers' screens too) */}
            <button onClick={async () => { const id = newAlert.id; clearAlert(); await supabase.from('sos_requests').update({ status:'resolved', resolved_at:new Date().toISOString() }).eq('id', id) }}
              style={{ background:'#fff', color:'#16A34A', border:'none', borderRadius:10, padding:'10px 18px', fontSize:13, fontWeight:800, cursor:'pointer' }}>
              ✓ Done
            </button>
            <button onClick={() => { clearAlert(); setActiveTab('kot') }} style={{ background:'#fff', color:'#DC2626', border:'none', borderRadius:10, padding:'10px 18px', fontSize:13, fontWeight:800, cursor:'pointer' }}>
              View →
            </button>
            <button onClick={clearAlert} style={{ background:'rgba(255,255,255,0.2)', border:'none', borderRadius:8, padding:'8px 12px', color:'#fff', fontSize:18, cursor:'pointer', lineHeight:1 }}>✕</button>
          </div>
          {/* Spacer so content doesn't hide under alert */}
          <div style={{ height:72 }} />
        </>
      )}

      {/* ── HEADER ── */}
      <div style={{ background:'var(--ink)', padding:'14px 20px', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
        <div>
          <div style={{ color:'#fff', fontWeight:800, fontSize:16 }}>
            Janu's <span style={{ color:'#E8890C' }}>Smart Serve</span>
            <span style={{ color:'rgba(255,255,255,0.5)', fontSize:12, fontWeight:500, marginLeft:8 }}>{isAdmin ? 'Admin' : stationLogin ? currentUser.name : 'Supervisor'}</span>
          </div>
          {eventData && (
            isAdmin
              ? <button onClick={() => setShowEventPicker(true)} style={{ background:'none', border:'none', padding:0, cursor:'pointer', textAlign:'left' }}>
                  <div style={{ color:'rgba(255,255,255,0.7)', fontSize:12, marginTop:2 }}>
                    📍 {eventData.name} <span style={{ color:'#E8890C', fontSize:11 }}>▾ change</span>
                  </div>
                </button>
              : <div style={{ color:'rgba(255,255,255,0.6)', fontSize:12, marginTop:2 }}>
                  📍 {eventData.name}
                </div>
          )}
        </div>
        <button onClick={() => setAuthed(false)} style={{ background:'rgba(255,255,255,0.1)', border:'none', color:'#fff', borderRadius:8, padding:'6px 12px', fontSize:12, fontWeight:600 }}>Logout</button>
      </div>

      {/* ── EVENT PICKER MODAL ── */}
      {showEventPicker && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', zIndex:200, display:'flex', alignItems:'flex-end' }} onClick={() => setShowEventPicker(false)}>
          <div onClick={e=>e.stopPropagation()} style={{ width:'100%', background:'#fff', borderRadius:'20px 20px 0 0', padding:'24px 20px 40px', maxHeight:'70vh', overflowY:'auto' }}>
            <div style={{ width:40, height:4, background:'#ddd', borderRadius:999, margin:'0 auto 16px' }}></div>
            <h3 style={{ fontSize:18, fontWeight:800, marginBottom:4 }}>Switch Event</h3>
            <p style={{ fontSize:13, color:'var(--ink2)', marginBottom:16 }}>Select the event you want to manage</p>

            {/* Status filter pills */}
            <div style={{ display:'flex', gap:6, marginBottom:14, flexWrap:'wrap' }}>
              {['active','planned','completed','all'].map(s => (
                <button key={s} onClick={e=>{e.stopPropagation();setPickerStatus(s)}}
                  style={{ padding:'5px 14px', borderRadius:999, fontSize:12, fontWeight:700, cursor:'pointer', border:'1.5px solid',
                    borderColor: pickerStatus===s ? statusColor(s==='all'?'active':s) : '#E5E7EB',
                    background:  pickerStatus===s ? statusBg(s==='all'?'active':s)   : '#fff',
                    color:       pickerStatus===s ? statusColor(s==='all'?'active':s): '#888' }}>
                  {s==='all'?'All':statusLabel(s)}
                </button>
              ))}
            </div>

            {allEvents
              .filter(ev => pickerStatus==='all' || eventStatus(ev.date)===pickerStatus)
              .map(ev => {
                const st = eventStatus(ev.date)
                return (
                  <button key={ev.id} onClick={() => { setEventData(ev); eventManuallySet.current = true; setShowEventPicker(false) }} style={{
                    width:'100%', background: eventData?.id===ev.id ? 'var(--ink)' : '#f5f5f5',
                    color: eventData?.id===ev.id ? '#fff' : '#333',
                    border:'none', borderRadius:12, padding:'14px 16px', marginBottom:8,
                    textAlign:'left', cursor:'pointer', display:'flex', justifyContent:'space-between', alignItems:'center'
                  }}>
                    <div>
                      <div style={{ fontWeight:700, fontSize:15 }}>{ev.name}</div>
                      <div style={{ fontSize:12, opacity:0.7, marginTop:3 }}>
                        📅 {new Date(ev.date).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'})}
                        {ev.venue && <span> · 📍 {ev.venue}</span>}
                        <span style={{ marginLeft:8, fontWeight:700,
                          color: eventData?.id===ev.id ? '#fff' : statusColor(st) }}>
                          {statusEmoji(st)} {statusLabel(st)}
                        </span>
                      </div>
                    </div>
                    {eventData?.id===ev.id && <span style={{ fontSize:20 }}>✓</span>}
                  </button>
                )
              })
            }
            {allEvents.filter(ev=>pickerStatus==='all'||eventStatus(ev.date)===pickerStatus).length===0 && (
              <div style={{ textAlign:'center', padding:24, color:'#999', fontSize:13 }}>No {statusLabel(pickerStatus)} events found</div>
            )}
          </div>
        </div>
      )}

      {/* ── TOP TABS ── */}
      {/* Plain flow. This was sticky and was being ignored - some ancestor has
          overflow set, which switches sticky off with no error - and a bar
          that only sometimes pins is worse than one that never does. The
          orders screen holds its own controls in place by measuring instead. */}
      <div style={{ background:'var(--ink)', display:'flex', overflowX:'auto',
        boxShadow:'0 2px 10px rgba(0,0,0,0.18)' }}>
        {TABS.map(tab => (
          <button key={tab.id} onClick={() => setActiveTab(tab.id)}
            style={{ flex:'1 1 0', minWidth:78, padding:'9px 6px 8px', background:'none',
              border:'none', cursor:'pointer', position:'relative',
              display:'flex', alignItems:'center', justifyContent:'center', gap:6,
              borderBottom: activeTab===tab.id ? '3px solid #E8890C' : '3px solid transparent' }}>
            <span style={{ fontSize:15 }}>{tab.emoji}</span>
            <span style={{ fontSize:12, whiteSpace:'nowrap',
              fontWeight: activeTab===tab.id ? 800 : 500,
              color: activeTab===tab.id ? '#fff' : 'rgba(255,255,255,0.55)' }}>{tab.label}</span>
            {tab.badge>0 && (
              <span style={{ background:'#DC2626', color:'#fff', fontSize:10, fontWeight:800,
                borderRadius:999, minWidth:17, height:17, display:'inline-flex',
                alignItems:'center', justifyContent:'center', padding:'0 4px' }}>{tab.badge}</span>
            )}
          </button>
        ))}
      </div>

      {/* ── CONTENT ── */}
      <div style={{ padding:'16px' }}>
        {/* Multi-kitchen events have no waiter assignment: the board is per kitchen and per KOT. */}
        {activeTab==='kot'     && eventData?.maestro && deskView==='desk' && (
          <Suspense fallback={<div style={{ padding:40, textAlign:'center', color:'#888' }}>Loading…</div>}>
            <ControlDesk eventData={eventData} onShowPrinters={() => setDeskView('printers')} />
          </Suspense>
        )}
        {activeTab==='kot'     && eventData?.maestro && deskView==='printers' && (
          <div>
            <button onClick={() => setDeskView('desk')} style={{ background:'var(--ink)', color:'#fff', border:'none',
              borderRadius:10, padding:'9px 16px', fontSize:13, fontWeight:800, cursor:'pointer', marginBottom:12 }}>
              ← Back to Control Desk</button>
            <KitchenBoard eventData={eventData} />
          </div>
        )}
        {activeTab==='kot'     && eventData?.multi_kitchen && !eventData?.maestro && <KitchenBoard eventData={eventData} />}
        {activeTab==='kot'     && !eventData?.multi_kitchen && <KOTDashboard eventData={eventData} station={stationLogin} isAdmin={isAdmin} onOrderCountChange={setOrderCount} onNewOrder={() => setOrderCount(c=>c+1)} />}
        {activeTab==='menu'    && <MenuManager eventData={eventData} onEventChange={setEventData} />}
        {activeTab==='reports' && eventData?.maestro && (
          <Suspense fallback={<div style={{ padding:40, textAlign:'center', color:'#888' }}>Loading…</div>}>
            <MaestroReports eventData={eventData} />
          </Suspense>
        )}
        {activeTab==='reports' && !eventData?.maestro && <ReportsDashboard eventData={eventData} onEventChange={setEventData} />}
        {activeTab==='feedback' && feedbackTab && <FeedbackReport eventData={eventData} />}
        {activeTab==='tables'  && <TableManager eventData={eventData} onEventChange={setEventData} />}
        {activeTab==='events'  && <EventManager onEventChange={(ev) => { setEventData(ev); loadEvents() }} />}
      </div>

      {/* "Print from this laptop" (Control › Kitchens & printers) keeps printing on every tab */}
      <PrintStationRunner />
      <AutoAssignRunner />
      <StationPrintRunner openId={eventData?.id} />

      {/* Docked over the board rather than living in a tab. A supervisor
          answering "table 12 has been waiting" needs to see table 12 while
          they type, and a tab would replace the very thing being asked about. */}
      {/* Chat is with captains: a guest self-service event has none */}
      {eventData && eventData.service_mode === 'captain' && !eventData.maestro && (
        <SupervisorChat eventData={eventData}
          meName={currentUser?.name || currentUser?.username || (isAdmin ? 'Admin' : 'Operator')}
          minimized={!chatOpen} unread={chatUnread} focus={chatFocus}
          onToggle={() => setChatOpen(o => !o)} />
      )}

    </div>
  )
}

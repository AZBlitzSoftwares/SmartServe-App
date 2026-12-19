import { useState, useEffect, useRef } from 'react'
import { supabase } from '../../lib/supabase'
import { readMenu, saveMenu } from '../../lib/cache'
import { watchChanges } from '../../lib/liveRev'
import janusLogo from '../../assets/janus_logo.jpg'
import { Loc, Bi } from '../MenuLang'
import { useLocal } from '../menuLangCtx'
import { fontFor } from '../../lib/menuLang'
import { NoteLine } from './DishNoteSheet'

// Categories may be stored session-prefixed ("Lunch - Starters") so the
// supervisor can show or hide a whole meal. Guests only ever see the
// course part ("Starters"). Module scope so every component here can use it.
function catLabel(name) {
  if (!name) return ''
  const i = name.indexOf(' - ')
  return i === -1 ? name : name.slice(i + 3).trim()
}


/* ── Animated Header Carousel ─────────────────────────────────────────── */
function HeaderCarousel({ eventData, tableNumber, isOnline, captain, onSwitchCaptain, captainTable, onCaptainBack }) {
  const hasWelcomeNote = !!(eventData?.welcome_note)
  const hasCatering = !!(eventData?.catering_company || eventData?.catering_logo_url)
  const totalSlides = 1 + (hasCatering ? 1 : 0) + (hasWelcomeNote ? 1 : 0)
  // slide 0 = janus, 1 = catering (if exists), 2 = welcome note (if exists)
  // simplified: always 0=catering(if exists), 1=janus, 2=welcome(if exists)
  const slideOrder = [
    ...(hasCatering ? ['catering'] : []),
    'janus',
    ...(hasWelcomeNote ? ['welcome'] : []),
  ]
  const [slideIdx, setSlideIdx] = useState(0)
  const [fade, setFade] = useState(true)

  useEffect(() => {
    if (slideOrder.length < 2) return
    const timer = setInterval(() => {
      setFade(false)
      setTimeout(() => {
        setSlideIdx(s => (s + 1) % slideOrder.length)
        setFade(true)
      }, 350)
    }, 5000)
    return () => clearInterval(timer)
  }, [slideOrder.length])

  const currentSlide = slideOrder[slideIdx] || 'janus'
  const isCateringSlide = currentSlide === 'catering'
  const isJanusSlide = currentSlide === 'janus'
  const isWelcomeSlide = currentSlide === 'welcome'

  return (
    <div style={{ background:'#1A0A0A', flexShrink:0, padding:'18px 12px', display:'flex', alignItems:'center', gap:6 }}>
      {/* Brand carousel — 80% width, 3 panels */}
      <div style={{ flex:8, borderRight:'1px solid rgba(255,255,255,0.12)', paddingRight:10, overflow:'hidden', position:'relative', minHeight:78 }}>

        {/* Catering Slide */}
        <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', gap:10, opacity: isCateringSlide ? (fade?1:0) : 0, transition:'opacity 0.35s ease', pointerEvents: isCateringSlide ? 'auto' : 'none' }}>
          {eventData?.catering_logo_url
            ? <img src={eventData.catering_logo_url} alt="" style={{ width:56, height:56, objectFit:'contain', borderRadius:12, background:'rgba(255,255,255,0.1)', padding:4, flexShrink:0, border:'1px solid rgba(255,255,255,0.2)' }} onError={e=>e.target.style.display='none'} />
            : <div style={{ width:52, height:52, borderRadius:11, background:'rgba(255,255,255,0.1)', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}><span style={{ fontSize:26 }}>🏷️</span></div>
          }
          <div>
            <div style={{ color:'#fff', fontWeight:900, fontSize:20, lineHeight:1.2 }}>{eventData?.catering_company || 'Catering Partner'}</div>
            <div style={{ color:'rgba(255,255,255,0.45)', fontSize:12, fontWeight:500 }}>Catering Partner</div>
          </div>
        </div>

        {/* Janu's Smart Serve Slide */}
        <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', gap:10, opacity: isJanusSlide ? (fade?1:0) : 0, transition:'opacity 0.35s ease', pointerEvents: isJanusSlide ? 'auto' : 'none' }}>
          <img src={janusLogo} alt="Janu's Smart Serve" style={{ width:56, height:56, objectFit:'contain', borderRadius:12, background:'rgba(255,255,255,0.08)', flexShrink:0, border:'1px solid rgba(255,255,255,0.2)' }} />
          <div>
            <div style={{ color:'#E8890C', fontWeight:900, fontSize:19, lineHeight:1.2, whiteSpace:'nowrap' }}>Janu's Smart Serve</div>
            <div style={{ color:'rgba(255,255,255,0.45)', fontSize:12, fontWeight:500 }}>Technology Partner</div>
          </div>
        </div>

        {/* Welcome Note Slide — 3rd panel */}
        {hasWelcomeNote && (
          <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', gap:10, opacity: isWelcomeSlide ? (fade?1:0) : 0, transition:'opacity 0.35s ease', pointerEvents: isWelcomeSlide ? 'auto' : 'none' }}>
            {eventData?.banner_image_url
              ? <img src={eventData.banner_image_url} alt="" style={{ width:44, height:44, objectFit:'cover', borderRadius:10, flexShrink:0, border:'1px solid rgba(255,255,255,0.2)' }} onError={e=>e.target.style.display='none'} />
              : <span style={{ fontSize:28, flexShrink:0 }}>🎉</span>
            }
            <div style={{ textAlign:'center' }}>
              <div style={{ color:'#FFE0A0', fontWeight:900, fontSize:18, lineHeight:1.3 }}>{eventData.welcome_note}</div>
            </div>
          </div>
        )}

        {/* Dot indicators */}
        {slideOrder.length > 1 && (
          <div style={{ position:'absolute', bottom:2, left:'50%', transform:'translateX(-50%)', display:'flex', gap:4 }}>
            {slideOrder.map((_, i) => (
              <span key={i} style={{ width:5, height:5, borderRadius:'50%', background: slideIdx===i ? '#E8890C' : 'rgba(255,255,255,0.3)', display:'block', transition:'background 0.3s' }} />
            ))}
          </div>
        )}
      </div>

      {/* Instagram QR strip removed — just carousel + table */}

      {/* Captain, or table. A captain's tablet moves between tables all
          evening, so a fixed table number here would be a lie. Switch hands
          the device to another captain without a restart or a reinstall. */}
      {captain ? (
        /* The table is the thing that matters on this screen now - a captain
           building an order needs to see, without thinking, which table it is
           going to. Their own name is secondary and sits above it small. */
        <div style={{ flex:2, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2 }}>
          {isOnline===false && <span style={{ background:'#DC2626', color:'#fff', fontSize:8, fontWeight:700, padding:'1px 4px', borderRadius:999 }}>OFFLINE</span>}
          <div style={{ color:'rgba(255,255,255,0.5)', fontSize:10, fontWeight:700,
            maxWidth:110, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
            {captain.name}
          </div>
          <div style={{ color:'rgba(255,255,255,0.5)', fontSize:10, fontWeight:600, letterSpacing:'0.5px' }}>TABLE</div>
          <div style={{ color:'#fff', fontSize:28, fontWeight:900, lineHeight:1 }}>{captainTable ?? '-'}</div>
          <button onClick={onCaptainBack}
            style={{ background:'rgba(232,137,12,0.25)', border:'1px solid rgba(232,137,12,0.6)',
              color:'#FFD9A0', borderRadius:999, padding:'3px 11px', fontSize:10,
              fontWeight:800, cursor:'pointer', marginTop:3 }}>
            {/* ss-multi-kitchen: a captain linked to a table does not change tables */}
            {eventData?.multi_kitchen && captain?.table_number != null && captain.table_number !== '' ? 'My table' : 'Change table'}
          </button>
        </div>
      ) : (
      <div style={{ flex:2, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:3 }}>
        {isOnline===false && <span style={{ background:'#DC2626', color:'#fff', fontSize:8, fontWeight:700, padding:'1px 4px', borderRadius:999 }}>OFFLINE</span>}
        <div style={{ color:'rgba(255,255,255,0.5)', fontSize:11, fontWeight:600, letterSpacing:'0.5px' }}>TABLE</div>
        <div style={{ color:'#fff', fontSize:28, fontWeight:900, lineHeight:1 }}>{tableNumber}</div>
      </div>
      )}
    </div>
  )
}

// captain is read by the bottom bar below - without it here the whole
// menu screen crashes with "captain is not defined" the moment it renders.
function MenuModal({ categories, items, onSelect, courseTiles, courseNow, onSelectCourse, cartCount, hasActiveOrders, onShowStatus, menuSheetOpen, onMenuSheetChange, onBack, captain }) {
  const L = useLocal()
  const open = menuSheetOpen
  const setOpen = onMenuSheetChange
  return (
    <>
      {/* One solid bar across the bottom instead of two buttons floating
          over the list. Floating, they sat on top of the dish photo on
          whichever row happened to be at the bottom of the scroll - and on
          a tablet that is most of the time.

          Lifts above the cart bar when the cart has items. The scroll area's
          bottom padding below matches these heights, so the last dish can
          always be scrolled clear of it. */}
      {/* ss-single-bar-64. Two stacked bars cost two rows the moment a dish
          was added, which on a ten inch tablet is most of a dish card. Once
          the cart has something in it, Track and MENU move down into the
          cart's own bar and this strip stands down entirely. */}
      {cartCount === 0 && (
      <div style={{ position:'fixed', left:0, right:0, zIndex:60,
        bottom: 0,
        background:'#fff', borderTop:'1px solid #ECECEC',
        boxShadow:'0 -4px 16px rgba(0,0,0,0.07)',
        /* ss-bar-inset-60. Jammed into the corners of a ten inch tablet these
           were genuinely hard to find, and on an eleven inch one the thumb
           never reaches them. */
        padding: cartCount>0 ? '9px 34px' : '9px 34px calc(9px + env(safe-area-inset-bottom))',
        display:'flex', alignItems:'center', gap:10, boxSizing:'border-box' }}>

        {/* Track sits left, so the two never fight for the same corner */}
        {/* A captain always has this: their orders are spread across the
            whole room, so "is anything waiting" cannot be answered from the
            menu screen the way a guest answers it for their own table. */}
        {(hasActiveOrders || captain) && (
          <button onClick={onShowStatus} style={{
            background:'#16A34A', color:'#fff', border:'none', borderRadius:999,
            padding:'11px 20px', fontSize:14, fontWeight:800, cursor:'pointer',
            display:'flex', alignItems:'center', gap:6, flexShrink:0
          }}>
            📦 <Bi en="Track" stack>Track</Bi>
          </button>
        )}

        <span style={{ flex:1 }} />

        <button onClick={()=>setOpen(true)} style={{
          background:'#1A0A0A', color:'#fff', border:'none', borderRadius:999,
          padding:'11px 22px', fontSize:14, fontWeight:800, cursor:'pointer',
          display:'flex', alignItems:'center', gap:8, letterSpacing:'0.5px', flexShrink:0
        }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          <Bi en="Menu" stack>MENU</Bi>
        </button>
      </div>
      )}
      {/* ss-single-bar-64-end */}

      {/* Category picker modal */}
      {open && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.6)', zIndex:200, display:'flex', alignItems:'flex-end' }} onClick={()=>setOpen(false)}>
          <div onClick={e=>e.stopPropagation()} style={{ width:'100%', background:'#fff', borderRadius:'20px 20px 0 0', padding:'20px 16px 40px', maxHeight:'70vh', overflowY:'auto' }}>
            <div style={{ width:40, height:4, background:'#ddd', borderRadius:999, margin:'0 auto 16px' }}></div>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:16 }}>
              <div style={{ width:40 }}></div>
              <h3 style={{ fontSize:18, fontWeight:800, textAlign:'center', flex:1 }}><Bi en="Browse Menu" stack>Browse Menu</Bi></h3>
              <button onClick={()=>setOpen(false)} style={{ background:'#1A0A0A', border:'none', borderRadius:999, width:40, height:40, fontSize:19, fontWeight:800, color:'#fff', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0, boxShadow:'0 2px 8px rgba(0,0,0,0.25)' }}>✕</button>
            </div>
            {/* A menu with courses (each course is a counter, one KOT each): the
                sheet lists the courses, as the filter row at the top does, with
                their categories underneath in small. Picking one shows that
                course. A menu without courses keeps the list of categories. */}
            {courseTiles ? (
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
                <button onClick={()=>{ onSelectCourse(null); setOpen(false) }}
                  style={{ gridColumn:'1 / -1', background: !courseNow ? '#1A0A0A' : '#F8F8F8', color: !courseNow ? '#fff' : '#1A1A1A',
                    border:'1.5px solid ' + (!courseNow ? '#1A0A0A' : '#EBEBEB'), borderRadius:14, padding:'13px 12px', cursor:'pointer',
                    display:'flex', justifyContent:'space-between', alignItems:'center', fontWeight:800, fontSize:14 }}>
                  <span><Bi en="All courses">All courses</Bi></span>
                  <span style={{ fontSize:12, fontWeight:600, opacity:0.7 }}>{items.length}</span>
                </button>
                {courseTiles.map(c => {
                  const on = courseNow === c.name
                  return (
                    <button key={c.name} data-course={c.name} onClick={()=>{ onSelectCourse(c.name); setOpen(false) }}
                      style={{ background: on ? '#FFF4E5' : '#F8F8F8', border:'1.5px solid ' + (on ? '#E8890C' : '#EBEBEB'), borderRadius:14,
                        padding:'13px 12px', textAlign:'left', cursor:'pointer', display:'flex', flexDirection:'column', gap:4, minWidth:0 }}>
                      <span style={{ display:'flex', justifyContent:'space-between', alignItems:'center', gap:8, width:'100%' }}>
                        <span style={{ fontWeight:800, fontSize:14, color:'#1A1A1A', minWidth:0, overflowWrap:'anywhere' }}>{c.name}
                          <Loc text={L.course(c.name)} block style={{ fontSize:13.5, fontWeight:700, color:'#7A4A00', lineHeight:1.35 }} /></span>
                        <span style={{ fontSize:12, color:'#888', fontWeight:600, flexShrink:0 }}>{c.count}</span>
                      </span>
                      {c.cats.length > 0 && !(c.cats.length === 1 && c.cats[0] === c.name) && (
                        <span style={{ fontSize:11, color:'#888', fontWeight:600, lineHeight:1.3, display:'-webkit-box', WebkitLineClamp:2, WebkitBoxOrient:'vertical', overflow:'hidden' }}>
                          {c.cats.join(' · ')}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            ) : (
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
              {/* Only list categories that actually have dishes right now.
                  Matches the rule the menu page already uses, so Browse Menu
                  never offers a section that turns out to be empty. */}
              {categories.filter(cat => items.some(i=>i.category_id===cat.id)).map(cat => {
                const count = items.filter(i=>i.category_id===cat.id).length
                return (
                  <button key={cat.id} onClick={()=>{ onSelect(cat.id); setOpen(false) }}
                    style={{ background:'#F8F8F8', border:'1.5px solid #EBEBEB', borderRadius:14, padding:'16px 12px', textAlign:'left', cursor:'pointer', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                    <span style={{ fontWeight:700, fontSize:14, color:'#1A1A1A' }}>{catLabel(cat.name)}
                      <Loc text={L.cat(cat)} block style={{ fontSize:13.5, fontWeight:700, color:'#7A4A00', lineHeight:1.35 }} /></span>
                    <span style={{ fontSize:12, color:'#888', fontWeight:600 }}>{count}</span>
                  </button>
                )
              })}
            </div>
            )}
            <button onClick={()=>setOpen(false)} style={{ width:'100%', marginTop:16, background:'#1A0A0A', color:'#fff', border:'none', borderRadius:14, padding:'15px', fontSize:15, fontWeight:800, cursor:'pointer' }}>
              ✕ <Bi en="Close">Close</Bi>
            </button>
          </div>
        </div>
      )}
    </>
  )
}

export default function MenuScreen({ tableNumber, eventData, cart, addToCart, removeFromCart, onMenuItems, cartCount, isOnline, onShowSOS, onShowHistory, onShowStatus, hasActiveOrders, showFeedbackBubble, onFeedbackBubbleClick, onShowFeedback, onShowContact, menuSheetOpen, setMenuSheetOpen, onBack, captain, onSwitchCaptain, captainTable, onCaptainBack, onChat, chatUnread = 0, onNote }) {
  // ss-menu-cache. Start from the last menu this device saw for the event
  // (src/lib/cache.js), so the dishes show at once. The fresh fetch below
  // always runs on open and replaces it.
  const L = useLocal()
  const [initialMenu] = useState(() => readMenu(eventData?.id))
  const [categories, setCategories] = useState(initialMenu?.categories || [])
  const [items, setItems] = useState(initialMenu?.items || [])
  const [search, setSearch] = useState('')
  const [vegMode, setVegMode] = useState('all')
  // Filters at the top, as on the Maestro captain tablet: a category (null = all) and a
  // course (null = all; the course row only shows when the dishes have two or more courses)
  const [catSel, setCatSel] = useState(null)
  // Course is a jump, not a filter (v2.19.1): every dish stays on the page, picking a
  // course scrolls to it and the guest scrolls on into the next courses. courseSel is
  // the course in view (its chip lit), kept up to date while scrolling.
  const [courseSel, setCourseSel] = useState(null)
  const [jumpTo, setJumpTo] = useState(null)      // { course, n }: scroll there after the render
  const spyRef = useRef({ raf: 0, at: null })   // at: where the last jump left the page
  const [loading, setLoading] = useState(!initialMenu)
  const sectionRefs = useRef({})
  const scrollRef = useRef()
  const shownRef = useRef(initialMenu?.json || null)  // menu on screen now
  const eventIdRef = useRef(eventData?.id)
  const startedRef = useRef(0)   // loads started
  const appliedRef = useRef(0)   // newest load whose answer has been used

  // Category order comes straight from sort_order, which the CSV importer sets
  // from the order categories first appear in the import file. This gives full
  // control from the sheet and supports custom names like "Lunch - Starters".
  // The Veg / Non-Veg filter is only useful when the menu actually has both.
  // On an all-veg menu the Non-Veg button would return nothing, which looks
  // like a fault to a guest - so we hide the whole row and save the space.
  const hasVeg    = items.some(i => i.is_veg !== false)
  const hasNonVeg = items.some(i => i.is_veg === false)

  function sortCategories(cats) {
    return [...cats].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
  }

  useEffect(() => {
    if (!eventData) return
    // Always fetch on open, even with a cached menu on screen: sold-out and
    // hidden dishes must drop off.
    loadMenu()
    // Real-time updates when supervisor hides/shows items (cloud). A category
    // or a whole course is hidden through menu_categories.
    const sub = supabase.channel('menu-realtime-'+eventData.id)
      .on('postgres_changes', { event:'UPDATE', schema:'public', table:'menu_items' }, () => loadMenu(false))
      .on('postgres_changes', { event:'INSERT', schema:'public', table:'menu_items' }, () => loadMenu(false))
      .on('postgres_changes', { event:'UPDATE', schema:'public', table:'menu_categories' }, () => loadMenu(false))
      .subscribe()
    // Event laptop (no realtime there): its change counter for the menu is
    // asked every 2 s and the menu reloads as soon as a dish, category or
    // course is hidden or shown (v2.20). Cloud: a reload every 15 s as well.
    const stop = watchChanges(() => loadMenu(false), { part:'menu', cloudMs:15000, everyMs:2000, safetyMs:60000 })
    return () => { supabase.removeChannel(sub); stop() }
  }, [eventData?.id])

  async function loadMenu(showSpinner = true) {
    const eventId = eventData.id
    const seq = ++startedRef.current
    if (eventIdRef.current !== eventId) {
      // A different event from the one on screen: start from its own cached
      // menu, or from nothing - never from the previous event's dishes.
      eventIdRef.current = eventId
      const c = readMenu(eventId)
      shownRef.current = c ? c.json : null
      setCategories(c ? c.categories : []); setItems(c ? c.items : [])
    }
    // The "Loading menu" spinner only when there is nothing to show yet.
    if (showSpinner && shownRef.current === null) setLoading(true)
    const { data: cats, error: catErr } = await supabase.from('menu_categories').select('*').eq('event_id', eventId).eq('is_visible', true).order('sort_order')
    const { data: catIds } = { data: (cats||[]).map(c=>c.id) }
    const { data: menuItems, error: itemErr } = catIds.length
      ? await supabase.from('menu_items').select('*').in('category_id', catIds).eq('is_available', true).order('name')
      : { data: [], error: null }
    // A newer load already answered, or this screen moved to another event.
    if (seq < appliedRef.current || eventIdRef.current !== eventId) return
    // A failed fetch (network down) keeps the menu already on screen instead
    // of blanking it. The next poll or realtime change tries again.
    if (catErr || itemErr) { setLoading(false); return }
    appliedRef.current = seq
    const freshCats = sortCategories(cats||[])
    const freshItems = menuItems||[]
    // what can be ordered now: a dish hidden at the desk leaves the cart too
    if (onMenuItems) { try { onMenuItems(freshItems) } catch { /* the menu itself is unaffected */ } }
    const json = saveMenu(eventId, freshCats, freshItems)
    if (json !== shownRef.current) {
      shownRef.current = json
      setCategories(freshCats)
      setItems(freshItems)
    }
    setLoading(false)
  }



  // Courses in the event's own order (events.courses), then any others as they come
  const courseOf = i => String(i.course || '').trim()
  const courseList = (() => {
    const have = [...new Set(items.map(courseOf).filter(Boolean))]
    const order = (eventData?.courses || []).map(c => String(c).trim())
    return [...order.filter(c => have.includes(c)), ...have.filter(c => !order.includes(c))]
  })()
  const showCourses = courseList.length >= 2
  const courseNow = showCourses && courseList.includes(courseSel) ? courseSel : null

  const matchVegOf = i => vegMode === 'all' || (vegMode==='veg' ? i.is_veg!==false : i.is_veg===false)
  const filtered = items.filter(i => {
    const sq = search.toLowerCase()
    // the event's language too: a guest may type the dish in Gujarati
    const matchSearch = search.length === 0 || i.name.toLowerCase().includes(sq) || (i.description||'').toLowerCase().includes(sq)
      || (L.on && (L.dish(i).toLowerCase().includes(sq) || L.dishDesc(i).toLowerCase().includes(sq)))
    // a search looks through the whole menu; the category and course filters are for browsing
    if (search.length > 0) return matchSearch && matchVegOf(i)
    return matchVegOf(i)
  })
  // categories that have dishes under the current course / veg filter
  const catsShown = categories.filter(cat => filtered.some(i => i.category_id === cat.id))
  const catNow = catSel && catsShown.some(c => c.id === catSel) ? catSel : null

  // Group items by category (for section view)
  const grouped = categories.map(cat => ({
    cat,
    items: filtered.filter(i => i.category_id === cat.id)
  })).filter(g => g.items.length > 0 && (!catNow || g.cat.id === catNow))
  const pickCat = id => { setCatSel(id); try { scrollRef.current?.scrollTo({ top: 0 }) } catch { /* old browser */ } }
  // a course: all dishes stay; scroll to the course's first section (All: to the top)
  const pickCourse = c => { setCatSel(null); setCourseSel(c); setJumpTo({ course: c, n: Date.now() }) }
  // The MENU button's sheet: the courses (with their categories) when the menu
  // has courses, otherwise the categories as before
  const courseTiles = showCourses ? courseList.map(c => {
    const inCourse = items.filter(i => courseOf(i) === c)
    return {
      name: c,
      count: inCourse.length,
      cats: categories.filter(cat => inCourse.some(i => i.category_id === cat.id)).map(cat => catLabel(cat.name)),
    }
  }) : null
  const pickCourseFromSheet = c => pickCourse(c)

  // the jump, once the page shows every section again
  useEffect(() => {
    if (!jumpTo) return
    const box = scrollRef.current
    if (!box) return
    let top = 0
    if (jumpTo.course) {
      const g = grouped.find(x => x.items.some(i => courseOf(i) === jumpTo.course))
      const el = g && sectionRefs.current[g.cat.id]
      if (el) top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    }
    try { box.scrollTo({ top: Math.max(0, top) }) } catch { box.scrollTop = Math.max(0, top) }
    // the picked course stays lit until the guest scrolls by hand (the last course may
    // be too short to reach the top of the page)
    spyRef.current.at = box.scrollTop
  }, [jumpTo])  // eslint-disable-line react-hooks/exhaustive-deps

  // while scrolling, light the chip of the course in view (All at the very top)
  const onMenuScroll = () => {
    if (!showCourses || search.length > 0 || spyRef.current.raf) return
    const groups = grouped
    spyRef.current.raf = requestAnimationFrame(() => {
      spyRef.current.raf = 0
      const box = scrollRef.current
      if (!box) return
      if (spyRef.current.at != null && Math.abs(box.scrollTop - spyRef.current.at) < 3) return
      spyRef.current.at = null
      let c = null
      if (box.scrollTop > 4) {
        const y = box.getBoundingClientRect().top + 12
        for (const g of groups) {
          const el = sectionRefs.current[g.cat.id]
          if (!el) continue
          if (el.getBoundingClientRect().top <= y) c = courseOf(g.items[0]) || null
          else break
        }
      }
      setCourseSel(prev => (prev === c ? prev : c))
    })
  }

  // Flat list for search
  const flatFiltered = search.length > 0 ? filtered : null

  const getQty = id => cart.find(c=>c.id===id)?.quantity||0
  // v2.22: the dish's note (Jain, Less spicy...) - on the tile once the dish is added
  const getNote = id => cart.find(c=>c.id===id)?.note||''

  // A dish tile: two to a row with the photo on top (the Maestro captain tablet shows three
  // without photos; here the photo sells the dish). Same colours as before.
  function ItemCard({ item }) {
    const qty = getQty(item.id)
    const note = qty > 0 && onNote ? getNote(item.id) : ''
    const isVeg = item.is_veg !== false
    // A captain's tablet: the Maestro captain tile - no photo, three to a row (two on a
    // phone, more on a wide screen): live tag on top, the name on up to three lines, one
    // line of description and + at the bottom (then − qty +). Guest tablets keep the photo.
    if (captain) return (
      <div className="ss-dish ss-ctile" data-dish={item.name}
        style={{ background: qty > 0 ? '#FFFBF0' : '#fff', borderRadius:10, display:'flex', flexDirection:'column', gap:3,
          padding: qty > 0 ? '7px 8px' : '8px 9px', minHeight:104, minWidth:0,
          boxShadow:'0 1px 2px rgba(0,0,0,0.06)', border: qty > 0 ? '2px solid #E8890C' : '1px solid #E5E5E5' }}>
        {(item.is_live_counter || qty > 0) && (
          <div style={{ display:'flex', alignItems:'center', flexWrap:'wrap', gap:4, minHeight:16 }}>
            {item.is_live_counter && <span style={{ fontSize:10, color:'#92400E', fontWeight:800, background:'#FEF3C7', padding:'1px 6px', borderRadius:4 }}>⏱ Live</span>}
            {qty > 0 && <span style={{ marginLeft:'auto', fontSize:10.5, color:'#9A5B00', fontWeight:800 }}><Bi en="added">{qty} added</Bi></span>}
          </div>
        )}
        <div style={{ display:'flex', alignItems:'flex-start', gap:6, minWidth:0 }}>
          <span style={{ display:'inline-flex', alignItems:'center', justifyContent:'center', width:12, height:12, borderRadius:2, border:'1.5px solid '+(isVeg?'#16A34A':'#DC2626'), flexShrink:0, marginTop:3 }}>
            <span style={{ width:5, height:5, borderRadius:'50%', background:isVeg?'#16A34A':'#DC2626', display:'block' }}></span>
          </span>
          <div style={{ minWidth:0 }}>
            <div style={{ fontWeight:700, fontSize:14, color:'#1A1A1A', lineHeight:1.24, display:'-webkit-box', WebkitLineClamp:3, WebkitBoxOrient:'vertical', overflow:'hidden', overflowWrap:'anywhere', minWidth:0 }}>{item.name}</div>
            {/* the dish in the event's language, right under the English */}
            <Loc text={L.dish(item)} block clamp={2} style={{ fontWeight:700, fontSize:13.5, color:'#7A4A00', lineHeight:1.4, marginTop:2, overflowWrap:'anywhere' }} />
          </div>
        </div>
        {item.description && <div style={{ fontSize:11, color:'#888', lineHeight:1.3, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', paddingLeft:18 }}>{item.description}</div>}
        {note && (
          <button type="button" data-testid="tile-note" onClick={() => onNote(item.id)}
            style={{ marginTop:3, border:'none', borderRadius:6, background:'#1A0A0A', color:'#fff', padding:'4px 7px', textAlign:'left',
              fontSize:11.5, fontWeight:900, lineHeight:1.3, cursor:'pointer', display:'-webkit-box', WebkitLineClamp:2,
              WebkitBoxOrient:'vertical', overflow:'hidden', overflowWrap:'anywhere' }}>✎ {note}</button>
        )}
        <div style={{ display:'flex', alignItems:'flex-end', justifyContent:'flex-end', gap:6, marginTop:'auto', paddingTop:4 }}>
          {qty > 0 && onNote && (
            <button type="button" data-testid="tile-add-note" onClick={() => onNote(item.id)} aria-label={(note ? 'Change the note for ' : 'Add a note for ') + item.name}
              style={{ marginRight:'auto', height:40, minWidth:40, padding:'0 9px', borderRadius:9, cursor:'pointer', fontSize:12.5, fontWeight:800,
                border: note ? 'none' : '1.5px dashed #E8890C', background: note ? '#1A0A0A' : '#FFFBF3', color: note ? '#fff' : '#B25F00',
                whiteSpace:'nowrap', display:'flex', alignItems:'center', justifyContent:'center', gap:3 }}>
              {note ? '✎' : <><span style={{ fontSize:15, lineHeight:1 }}>+</span>Note</>}
            </button>
          )}
          {qty===0
            ? <button onClick={()=>addToCart(item)} aria-label={'Add '+item.name} style={{ width:44, height:40, borderRadius:9, border:0, background:'#E8890C', color:'#fff', fontSize:22, fontWeight:800, lineHeight:1, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>+</button>
            : <div style={{ display:'flex', alignItems:'center', background:'#E8890C', borderRadius:9, overflow:'hidden', height:40 }}>
                <button onClick={()=>removeFromCart(item.id)} aria-label={'Remove '+item.name} style={{ background:'none', border:'none', color:'#fff', fontSize:22, fontWeight:800, cursor:'pointer', padding:'0 11px', height:40, lineHeight:1 }}>−</button>
                <span style={{ color:'#fff', fontWeight:800, fontSize:15, minWidth:18, textAlign:'center' }}>{qty}</span>
                <button onClick={()=>addToCart(item)} aria-label={'Add '+item.name} style={{ background:'none', border:'none', color:'#fff', fontSize:22, fontWeight:800, cursor:'pointer', padding:'0 11px', height:40, lineHeight:1 }}>+</button>
              </div>
          }
        </div>
      </div>
    )
    return (
      <div className="ss-dish" data-dish={item.name}
        style={{ background:'#fff', borderRadius:14, overflow:'hidden', display:'flex', flexDirection:'column',
          boxShadow:'0 1px 3px rgba(0,0,0,0.08)', border: qty > 0 ? '2px solid #E8890C' : '1px solid #EDEDED', minWidth:0 }}>
        {/* The photo band: 5% shorter than before v2.18.1 (was clamp(110px, min(22vw, 21vh), 180px)),
            so the English and Gujarati names have room; a touch more colour and contrast makes
            food photos look richer. */}
        <div style={{ position:'relative', height:'clamp(104px, min(21vw, 20vh), 171px)', background:'linear-gradient(135deg,#F7F4FB,#E8E0F0)', flexShrink:0, overflow:'hidden' }}>
          {item.photo_url
            ? <img src={item.photo_url} alt={item.name} loading="lazy" decoding="async" style={{ width:'100%', height:'100%', objectFit:'cover', objectPosition:'center', display:'block', filter:'saturate(1.08) contrast(1.04)' }} onError={e=>e.target.style.display='none'} />
            : <div style={{ width:'100%', height:'100%', display:'flex', alignItems:'center', justifyContent:'center', fontSize:40 }}>🍽️</div>
          }
          {item.is_live_counter && <span style={{ position:'absolute', top:8, left:8, fontSize:10, color:'#92400E', fontWeight:800, background:'#FEF3C7', padding:'2px 8px', borderRadius:999 }}>⏱ <Bi en="Live counter">Live counter</Bi></span>}
          {qty > 0 && <span style={{ position:'absolute', top:8, right:8, fontSize:12, color:'#fff', fontWeight:900, background:'#E8890C', padding:'2px 9px', borderRadius:999 }}><Bi en="added">{qty} added</Bi></span>}
        </div>
        <div style={{ padding:'10px 11px 11px', display:'flex', flexDirection:'column', flex:1, minWidth:0 }}>
          <div style={{ display:'flex', alignItems:'flex-start', gap:6, marginBottom:4 }}>
            <span style={{ display:'inline-flex', alignItems:'center', justifyContent:'center', width:15, height:15, borderRadius:3, border:'2px solid '+(isVeg?'#16A34A':'#DC2626'), flexShrink:0, marginTop:2 }}>
              <span style={{ width:6, height:6, borderRadius:'50%', background:isVeg?'#16A34A':'#DC2626', display:'block' }}></span>
            </span>
            <div style={{ minWidth:0 }}>
              {/* v2.22.1: the dish name in real bold - bigger, black, with a thin stroke (Manrope stops at 800,
                  which reads only semi-bold on the tablets); the second language a touch lighter under it */}
              <div style={{ fontWeight:800, fontSize:17, color:'#000', WebkitTextStroke:'0.45px #000', letterSpacing:'0.1px', lineHeight:1.28, display:'-webkit-box', WebkitLineClamp:2, WebkitBoxOrient:'vertical', overflow:'hidden' }}>{item.name}</div>
              {/* the dish in the event's language, right under the English */}
              <Loc text={L.dish(item)} block clamp={2} style={{ fontWeight:600, fontSize:14.5, color:'#7A4A00', lineHeight:1.4, marginTop:2 }} />
            </div>
          </div>
          {item.description && <div style={{ fontSize:12, color:'#888', lineHeight:1.45, marginBottom: L.dishDesc(item) ? 3 : 8, display:'-webkit-box', WebkitLineClamp:2, WebkitBoxOrient:'vertical', overflow:'hidden' }}>{item.description}</div>}
          <Loc text={L.dishDesc(item)} block clamp={2} style={{ fontSize:12.5, color:'#8A6A3A', lineHeight:1.5, marginBottom:8 }} />
          <div style={{ marginTop:'auto', paddingTop:4 }}>
          {qty===0
            ? <button onClick={()=>addToCart(item)} style={{ width:'100%', background:'#fff', color:'#E8890C', border:'1.5px solid #E8890C', borderRadius:9, padding: L.ph('Add') ? '6px 0' : '9px 0', fontSize:14, fontWeight:800, cursor:'pointer', letterSpacing:'0.3px' }}><Bi en="Add" stack>ADD +</Bi></button>
            : <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', background:'#E8890C', borderRadius:9, overflow:'hidden' }}>
                <button onClick={()=>removeFromCart(item.id)} style={{ background:'none', border:'none', color:'#fff', fontSize:22, fontWeight:800, cursor:'pointer', padding:'5px 18px', lineHeight:1 }}>−</button>
                <span style={{ color:'#fff', fontWeight:800, fontSize:15, minWidth:22, textAlign:'center' }}>{qty}</span>
                <button onClick={()=>addToCart(item)} style={{ background:'none', border:'none', color:'#fff', fontSize:22, fontWeight:800, cursor:'pointer', padding:'5px 18px', lineHeight:1 }}>+</button>
              </div>
          }
          {qty > 0 && onNote && <NoteLine note={note} onOpen={() => onNote(item.id)} size="tile" />}
          </div>
        </div>
      </div>
    )
  }
  // Captain tiles: three to a row, as on the Maestro captain tablet (columns set by the
  // ss-ctiles rules below, so a phone gets two and a wide screen more)
  const TILE_GRID = captain
    ? { display:'grid', gap:7, padding:'10px 10px 4px', alignItems:'stretch' }
    : { display:'grid', gridTemplateColumns:'repeat(2, minmax(0, 1fr))', gap:12, padding:'12px 12px 4px' }
  const TILE_CLASS = captain ? 'ss-ctiles' : undefined
  // Filter chips: same look as the rest of the app (dark when chosen, amber outline otherwise)
  const chip = on => ({ flexShrink:0, padding:'6px 14px', borderRadius:999, fontSize:13, fontWeight:800, cursor:'pointer',
    border:'1.5px solid ' + (on ? '#1A0A0A' : 'rgba(232,137,12,0.55)'), background: on ? '#1A0A0A' : '#fff', color: on ? '#fff' : '#3A2A1A',
    whiteSpace:'nowrap' })
  const rowLbl = { flexShrink:0, fontSize:10, fontWeight:800, color:'#999', letterSpacing:'0.6px', textTransform:'uppercase', marginRight:2 }

  return (
    <div style={{ height:'100vh', display:'flex', flexDirection:'column', background:'#F5F5F5', overflow:'hidden' }}>

      {/* HEADER — Animated carousel brand | Table */}
      <HeaderCarousel eventData={eventData} tableNumber={tableNumber} isOnline={isOnline}
        captain={captain} onSwitchCaptain={onSwitchCaptain}
        captainTable={captainTable} onCaptainBack={onCaptainBack} />

      {/* ACTION BAR + SEARCH on one row */}
      <div style={{ display:'flex', gap:8, padding:'8px 14px', background:'#fff',
        borderBottom:'1px solid #eee', flexShrink:0, alignItems:'center' }}>

        {/* Guest features. A captain is taking someone else's order, so their
            history and their rating are not the captain's to give. */}
        <button onClick={onShowHistory} style={{ display: captain ? 'none' : 'inline-block', flexShrink:0, background:'#fff', color:'#333',
          border:'1.5px solid #ddd', borderRadius:999, padding:'8px 14px', fontSize:12,
          fontWeight:600, cursor:'pointer', whiteSpace:'nowrap' }}>📋 <Bi en="History" stack>History</Bi></button>

        {/* ss-help-guest-only. Help was opened to captains in 46c and closed
            again here at the caterer's request - a captain standing at the
            table simply tells a waiter, which is faster than the app. */}
        {eventData?.call_waiter_enabled!==false && !captain && (
          <button onClick={onShowSOS} style={{ flexShrink:0, background:'#FEF3C7', color:'#92400E',
            border:'1.5px solid #FCD34D', borderRadius:999, padding:'8px 14px', fontSize:12,
            fontWeight:700, cursor:'pointer', whiteSpace:'nowrap' }}>🔔 <Bi en="Help" stack>Help</Bi></button>
        )}

        {/* Feedback - opens the detailed page directly, no face popup first */}
        {/* Amber like the rest, but deliberately not flashing: two pulsing
            things on one screen compete, and the one we want pressed is
            Order Now. Add ss-cta on its own to make it flash. */}
        <button onClick={onShowFeedback} className="ss-cta ss-cta-still"
          style={{ display: captain ? 'none' : 'inline-flex', flexShrink:0, borderRadius:999,
            padding:'8px 15px', fontSize:12, whiteSpace:'nowrap', alignItems:'center', gap:4 }}>⭐ <Bi en="Feedback" stack>Feedback</Bi></button>

        {/* Contact us - guest tablets only, never a captain's */}
        {!captain && onShowContact && (
          <button data-testid="contact-btn" onClick={onShowContact} style={{ flexShrink:0, background:'#1B2559', color:'#fff',
            border:'1.5px solid #1B2559', borderRadius:999, padding:'8px 14px', fontSize:12,
            fontWeight:700, cursor:'pointer', whiteSpace:'nowrap' }}>📞 <Bi en="Contact us" stack>Contact us</Bi></button>
        )}

        {/* ss-menu-chat-button. Up here rather than in the bottom bar: that
            bar stands down the moment a dish is added, which is exactly when
            a captain is most likely to be asking "is this one finished?".
            This row never goes away, and for a captain it is otherwise empty -
            History, Help and Feedback all belong to the guest. */}
        {captain && onChat && (
          <button onClick={onChat} style={{ position:'relative', flexShrink:0,
            background:'#1A0A0A', color:'#fff', border:'2px solid #E8890C',
            borderRadius:999, padding:'6px 14px', fontSize:12, fontWeight:800,
            cursor:'pointer', whiteSpace:'nowrap', display:'inline-flex',
            alignItems:'center', gap:6 }}>
            💬 Operator
            {chatUnread > 0 && (
              <span style={{ background:'#DC2626', color:'#fff', borderRadius:999,
                minWidth:18, height:18, fontSize:10, fontWeight:900, padding:'0 5px',
                display:'inline-flex', alignItems:'center', justifyContent:'center' }}>
                {chatUnread}
              </span>
            )}
          </button>
        )}

        <div style={{ flex:1, minWidth:0, background:'#F5F5F5', borderRadius:999,
          padding:'7px 14px', display:'flex', alignItems:'center', gap:6 }}>
          <span style={{ fontSize:14 }}>🔍</span>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder={L.ph('Search dishes') ? 'Search dishes · ' + L.ph('Search dishes') : 'Search dishes...'}
            style={{ border:'none', outline:'none', flex:1, minWidth:0, fontSize:13,
              fontFamily: L.on ? fontFor(L.info) : 'Manrope', background:'transparent' }} />
          {search.length>0 && (
            <button onClick={()=>setSearch('')} style={{ background:'none', border:'none',
              fontSize:15, color:'#999', cursor:'pointer', padding:0 }}>✕</button>
          )}
        </div>
      </div>

      {/* FILTERS at the top: Course first (only when the dishes have courses) - a tap
          jumps to that course, every dish stays on the page - with Veg / Non-Veg at its
          end (only when the menu has both), then Category. Hidden while searching: a
          search looks through the whole menu. */}
      {search.length === 0 && catsShown.length > 0 && (
        <div className="ss-filters" style={{ background:'#fff', borderBottom:'1px solid #eee', flexShrink:0, padding:'7px 0 7px' }}>
          {(showCourses || (hasVeg && hasNonVeg)) && (
            <div style={{ display:'flex', alignItems:'center', gap:7, marginBottom:7, padding:'0 14px' }}>
              {showCourses && (
                <div className="ss-frow" style={{ display:'flex', alignItems:'center', gap:7, overflowX:'auto', scrollbarWidth:'none', flex:1, minWidth:0 }}>
                  <span style={rowLbl}><Bi en="Course">Course</Bi></span>
                  <button style={chip(!courseNow)} onClick={() => pickCourse(null)}><Bi en="All">All</Bi></button>
                  {courseList.map(c => (
                    <button key={c} style={chip(courseNow === c)} onClick={() => pickCourse(c)}>{c}<Loc text={L.course(c)} sep=" · " /></button>
                  ))}
                </div>
              )}
              {hasVeg && hasNonVeg && (
                <div style={{ display:'flex', gap:6, flexShrink:0, marginLeft: showCourses ? 0 : 0 }}>
                  {/* the green and red dots say Veg / Non-Veg in any language: no second line here,
                      so the course chips keep the room */}
                  {[['all','🍽️ All'],['veg','🟢 Veg'],['nonveg','🔴 Non-Veg']].map(([val,label]) => (
                    <button key={val} onClick={()=>setVegMode(val)} style={{ flexShrink:0, padding:'5px 12px', borderRadius:999, fontSize:12, fontWeight:700, border:'1.5px solid', cursor:'pointer', background:vegMode===val?(val==='veg'?'#16A34A':val==='nonveg'?'#DC2626':'#1A0A0A'):'#fff', color:vegMode===val?'#fff':'#555', borderColor:vegMode===val?'transparent':'#ddd', whiteSpace:'nowrap' }}>{label}</button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="ss-frow" style={{ display:'flex', alignItems:'center', gap:7, padding:'0 14px', overflowX:'auto', scrollbarWidth:'none' }}>
            <span style={rowLbl}><Bi en="Category">Category</Bi></span>
            <button style={chip(!catNow)} onClick={() => pickCat(null)}><Bi en="All">All</Bi></button>
            {catsShown.map(cat => (
              <button key={cat.id} style={chip(catNow === cat.id)} onClick={() => pickCat(catNow === cat.id ? null : cat.id)}>{catLabel(cat.name)}<Loc text={L.cat(cat)} sep=" · " /></button>
            ))}
          </div>
        </div>
      )}

      {/* SCROLLABLE MENU CONTENT */}
      {/* ss-scroll-pad-64. One bar either way now, so the old 200px gap for
          two stacked bars would just be dead space at the end of the list. */}
      {captain && <style>{`.ss-ctiles{grid-template-columns:repeat(3,minmax(0,1fr))}@media screen and (min-width:1000px){.ss-ctiles{grid-template-columns:repeat(auto-fill,minmax(190px,1fr))}}@media screen and (max-width:420px){.ss-ctiles{grid-template-columns:repeat(2,minmax(0,1fr))}}`}</style>}
      <div ref={scrollRef} onScroll={onMenuScroll} style={{ flex:1, overflowY:'auto',
        paddingBottom: 110 }}>
        {loading ? (
          <div style={{ textAlign:'center', padding:60, color:'#888' }}><Bi en="Loading menu" stack>Loading menu...</Bi></div>
        ) : search.length>0 ? (
          // SEARCH RESULTS — flat list
          <>
            <div style={{ padding:'10px 16px 6px', fontSize:13, color:'#888', fontWeight:600 }}>{filtered.length} results for "{search}"</div>
            {filtered.length===0
              ? <div style={{ textAlign:'center', padding:60 }}><div style={{ fontSize:40, marginBottom:12 }}>🔍</div><div style={{ color:'#888', fontWeight:600 }}><Bi en="No dishes found" stack>No dishes found</Bi></div></div>
              : <div className={TILE_CLASS} style={TILE_GRID}>{filtered.map(item => <ItemCard key={item.id} item={item} />)}</div>
            }
          </>
        ) : (
          // GROUPED BY CATEGORY with sticky section headers
          grouped.length===0
            ? <div style={{ textAlign:'center', padding:60 }}><div style={{ fontSize:40, marginBottom:12 }}>🍽️</div><div style={{ color:'#888', fontWeight:600 }}>No items available</div></div>
            : grouped.map(({ cat, items: catItems }) => (
              <div key={cat.id} ref={el=>sectionRefs.current[cat.id]=el}>
                {/* Sticky category header — dark, bold, unmissable */}
                <div style={{ position:'sticky', top:0, zIndex:10, background:'#1A0A0A', padding:'10px 16px', display:'flex', alignItems:'center', gap:10 }}>
                  <span style={{ fontWeight:900, fontSize:15, color:'#E8890C', letterSpacing:'0.5px', textTransform:'uppercase' }}>{catLabel(cat.name)}</span>
                  <Loc text={L.cat(cat)} style={{ fontWeight:800, fontSize:15, color:'#FFD9A0' }} />
                  <span style={{ fontSize:11, color:'rgba(255,255,255,0.5)', background:'rgba(255,255,255,0.1)', padding:'2px 8px', borderRadius:999, fontWeight:600 }}>{catItems.length} item{catItems.length!==1?'s':''}</span>
                </div>
                <div className={TILE_CLASS} style={TILE_GRID}>{catItems.map(item => <ItemCard key={item.id} item={item} />)}</div>
              </div>
            ))
        )}
      </div>

      {/* FLOATING BOTTOM BUTTONS — MENU (right) + Track Order (left of menu) */}
      {search.length === 0 && categories.length > 0 && (
        <MenuModal categories={categories} items={items} onSelect={id => pickCat(id)}
          courseTiles={courseTiles} courseNow={courseNow} onSelectCourse={pickCourseFromSheet} cartCount={cartCount} hasActiveOrders={hasActiveOrders} onShowStatus={onShowStatus} menuSheetOpen={menuSheetOpen} onMenuSheetChange={setMenuSheetOpen} onBack={onBack} captain={captain} />
      )}

      {/* FEEDBACK BUBBLE */}
      {showFeedbackBubble && (
        <>
          <style>{`@keyframes fbP{0%,100%{transform:translateY(0)}40%{transform:translateY(-12px)}70%{transform:translateY(-5px)}}.fbb{animation:fbP 1.8s ease-in-out infinite}`}</style>
          <button className="fbb" onClick={onFeedbackBubbleClick} style={{ position:'fixed', bottom:cartCount>0?90:28, right:16, zIndex:80, background:'#E8890C', border:'3px solid #fff', borderRadius:50, padding:'13px 16px', display:'flex', flexDirection:'column', alignItems:'center', gap:3, cursor:'pointer', boxShadow:'0 8px 28px rgba(232,137,12,0.6)', color:'#fff', minWidth:76 }}>
            <span style={{ fontSize:28 }}>⭐</span>
            <span style={{ fontSize:10, fontWeight:800, whiteSpace:'nowrap' }}>Rate Us!</span>
          </button>
        </>
      )}
    </div>
  )
}

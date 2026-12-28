import { useState, useEffect, useRef } from 'react'
import { supabase } from '../../lib/supabase'
import { usePending } from './Outbox'
import { FaceSVG, SENTIMENT_CONFIG } from './FeedbackModal'
import { chairsLabel, kotState, learnServerTime } from './mkShared'
import { Bi } from '../MenuLang'

/* ss-multi-kitchen: "Sent to N kitchens". One row per KOT with its print
   status live - Printing..., Printed, or Failed (the operator's desk raises
   that one itself) - and later Delivered. Read every 2 seconds while the
   screen is up, and on Realtime as well where it is available. */
function KotList({ mk }) {
  const seed = (mk?.kots || []).map(k => ({
    kitchen_id: k.kitchen_id, kitchen_name: k.kitchen, kot_no: k.kot_no,
    status: 'open', print_status: 'queued',
  }))
  const [kots, setKots] = useState(seed)
  const learnedRef = useRef(false)

  useEffect(() => {
    const id = mk?.orderId
    if (!id) return
    let stop = false
    async function load() {
      try {
        const { data, error } = await supabase.from('kots')
          .select('id, kitchen_id, kitchen_name, kot_no, status, print_status, created_at')
          .eq('order_id', id).eq('kind', 'order')
        if (stop || error || !data || !data.length) return
        if (!learnedRef.current && mk.sentAt) {
          learnedRef.current = true
          learnServerTime(mk.sentAt, data[0].created_at)
        }
        // Keep the order the database gave at send time
        const pos = k => {
          const i = seed.findIndex(s => s.kot_no === k.kot_no || (s.kitchen_id && s.kitchen_id === k.kitchen_id))
          return i === -1 ? 999 : i
        }
        setKots([...data].sort((a, b) => pos(a) - pos(b)))
      } catch (e) { /* the next poll covers it */ }
    }
    load()
    const t = setInterval(load, 2000)
    let sub = null
    try {
      sub = supabase.channel('mk-genie-' + id)
        .on('postgres_changes', { event:'*', schema:'public', table:'kots', filter:'order_id=eq.' + id }, () => load())
        .subscribe()
    } catch (e) { sub = null }
    return () => { stop = true; clearInterval(t); if (sub) supabase.removeChannel(sub) }
  }, [mk?.orderId])

  const n = kots.length
  const cols = Math.max(1, Math.min(n, 3))
  return (
    <div style={{ width:'100%', display:'flex', flexDirection:'column', alignItems:'center', gap:'0.8vh', flexShrink:0 }}>
      <div style={{ fontSize:'clamp(13px, 1.9vh, 16px)', fontWeight:800, color:'#4B4B4B', textAlign:'center' }}>
        {n ? 'Sent to ' + n + (n === 1 ? ' kitchen' : ' kitchens') : 'Sent to the kitchens'}
      </div>
      <div style={{ width:'100%', maxWidth: cols * 290, display:'grid',
        gridTemplateColumns:'repeat(' + cols + ', minmax(0, 1fr))', gap:8 }}>
        {kots.map((k, i) => {
          const st = kotState(k)
          return (
            <div key={k.id || k.kot_no || i} style={{ display:'flex', alignItems:'center', gap:10,
              background:'#fff', border:'1.5px solid ' + (st.key === 'failed' ? '#FECACA' : '#E7E7E7'),
              borderRadius:14, padding:'clamp(8px, 1.3vh, 12px) 14px', minWidth:0,
              boxShadow:'0 2px 10px rgba(0,0,0,0.05)' }}>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontWeight:900, fontSize:15, color:'#1A0A0A', whiteSpace:'nowrap',
                  overflow:'hidden', textOverflow:'ellipsis' }}>{k.kitchen_name || 'Kitchen'}</div>
                <div style={{ fontSize:12, color:'#888', fontWeight:700 }}>KOT {k.kot_no || '—'}</div>
              </div>
              <span style={{ background:st.bg, color:st.fg, fontWeight:900, fontSize:12.5,
                padding:'5px 11px', borderRadius:999, flexShrink:1, minWidth:0, textAlign:'center',
                lineHeight:1.25 }}>{st.label}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* Genie confirmation screen.

   Everything must fit one screen with no scrolling, on tablets of
   different heights. The video is therefore capped as a share of
   the viewport rather than given its natural size, and the whole
   screen is locked to the viewport with overflow hidden. Text and
   spacing are sized in vh-aware steps so a short screen tightens
   up instead of pushing Place Another Order out of view.

   Exits, all of which clear the timer:
     Place Another Order  -> Menu
     any face     -> feedback saved -> Welcome
     30s timeout  -> Welcome

   CAPTAIN MODE differs in three ways, and only three:

     - No feedback faces. The captain is not the diner; a rating from
       them would be a rating of their own service, which is worthless
       to the caterer and pollutes the feedback report.
     - The table number is shown, because a captain works every table
       in the room and needs to see the order went where they meant.
     - The timeout goes back to the table grid, not to a Welcome screen
       the captain does not have. The animation itself runs its full
       thirty seconds in both apps - the captain sees exactly what the
       guest sees - and Place Another Order is on screen the whole
       time for anyone who wants to leave early.                       */

// One length for both apps. Eight seconds cut the video off halfway,
// which is why the captain only ever saw half a genie.
const SECONDS = 30

export default function GenieScreen({ tableData, eventData, orderId, onOrderAgain, onDone, captain, forTable, mk }) {
  const captainMode = !!captain
  // ss-multi-kitchen: set only for a captain order sent through the chair
  // picker. Null for every guest and every ordinary captain order.
  const multi = captainMode && !!mk
  // v2.31: the Wi-Fi did not answer, the order still waits on this tablet (components/guest/Outbox)
  const pending = usePending()
  const waiting = captainMode && String(orderId || '').startsWith('offline-') && pending.some(o => 'offline-' + o.id === orderId)
  const [left, setLeft] = useState(SECONDS)
  const [saving, setSaving] = useState(false)
  const [chosen, setChosen] = useState(null)
  const videoRef = useRef(null)
  const doneRef = useRef(false)

  useEffect(() => {
    const t = setInterval(() => {
      setLeft(prev => {
        if (prev <= 1) {
          clearInterval(t)
          // A captain goes back to the menu, not to a Welcome screen they
          // do not have. onOrderAgain is exactly that route.
          if (!doneRef.current) {
            doneRef.current = true
            captainMode ? onOrderAgain() : onDone()
          }
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(t)
  }, [])

  // Sound on by default. Browsers block autoplay with audio unless
  // they treat it as user-initiated, so a rejected play() retries
  // muted - a silent genie beats an empty box.
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.muted = eventData?.video_sound_enabled === false
    const p = v.play()
    if (p && p.catch) p.catch(() => { v.muted = true; v.play().catch(() => {}) })
  }, [])

  async function pickFace(key) {
    if (saving || doneRef.current) return
    setChosen(key); setSaving(true)
    try {
      const toRating = { excellent: 5, good: 3, average: 2 }
      const payload = {
        event_id:     eventData?.id || null,
        table_number: tableData?.table_number || null,
        rating:       toRating[key] || 3,
      }
      // Offline ids are not UUIDs and would break the constraint
      if (orderId && !String(orderId).startsWith('offline-')) payload.order_id = orderId
      await supabase.from('feedback').insert(payload)
    } catch (e) {
      console.error('Quick feedback error:', e)
    }
    doneRef.current = true
    onDone()
  }

  return (
    <div className="ss-fullh" style={{ position:'fixed', inset:0, zIndex:90, background:'#EDEDED',
      overflow:'hidden',
      display:'flex', flexDirection:'column', alignItems:'center',
      justifyContent:'flex-start', gap:'0.9vh', padding:'1.4vh 12px' }}>

      {/* Countdown, floated so it takes no layout height */}
      <div style={{ position:'absolute', top:14, right:14, background:'rgba(0,0,0,0.55)',
        color:'#fff', borderRadius:999, padding:'5px 14px', fontSize:13, fontWeight:800 }}>
        {left}s
      </div>

      {/* Which table this went to. Only in captain mode - a guest already
          knows which table they are sitting at. */}
      {captainMode && forTable != null && forTable !== '' && (
        <div style={{ position:'absolute', top:14, left:14, background:'#16A34A',
          color:'#fff', borderRadius:999, padding:'6px 16px', fontSize:14, fontWeight:900,
          boxShadow:'0 3px 12px rgba(22,163,74,0.45)' }}>
          TABLE {forTable}
          {multi && mk.chairs?.length > 0 && (
            ' · ' + chairsLabel(mk.chairs, parseInt(eventData?.chairs_per_table, 10) || 10).toUpperCase()
          )}
        </div>
      )}

      {/* Video capped by viewport height, never by its own size */}
      {/* Clipping frame. The video is scaled up and nudged upward so the
          generator's watermark in the bottom right corner falls outside
          the frame and is never painted. The same scale enlarges the
          genie, which was wanted regardless.

          This hides the watermark rather than removing it - the real fix
          is a re-export of the clip without it. */}
      {/* A fixed 3:4 frame, height-limited, with the video filling it.
          The source is 9:16, so filling 3:4 crops about a quarter of the
          height and makes the picture roughly a third wider - that is the
          side space being used, without any stretching.

          objectPosition biases the crop upward so more comes off the
          bottom than the top: the generator watermark in the bottom right
          goes, the genie's head near the top stays. */}
      <div style={{ flex:'1 1 auto', minHeight:0, aspectRatio:'3 / 4',
        maxWidth:'min(100%, 70vh)', overflow:'hidden', borderRadius:16,
        background:'#EDEDED', margin:'0 auto' }}>
        <video ref={videoRef} playsInline preload="auto"
          onEnded={e => { try { e.currentTarget.pause() } catch (err) {} }}
          style={{ height:'100%', width:'100%', objectFit:'cover',
            objectPosition:'50% 35%', display:'block' }}>
          <source src="/videos/genie.mp4" type="video/mp4" />
        </video>
      </div>

      <div style={{ fontSize:'clamp(15px, 2.1vh, 19px)', fontWeight:800, color:'#1A0A0A',
        fontStyle:'italic', letterSpacing:'0.3px', textAlign:'center', flexShrink:0, marginTop:'0.6vh' }}>
        Jo Hukum Mere Aaka
      </div>

      <div style={{ fontSize:'clamp(18px, 2.9vh, 26px)', fontWeight:900, color:'#1A0A0A',
        textAlign:'center', lineHeight:1.25, maxWidth:520, flexShrink:0 }}>
        {captainMode ? (waiting ? 'NOT SENT YET. Kept on this tablet, it goes by itself.' : 'Order placed') : <Bi en="Your order will be served in few minutes" stack>Your order will be served in few minutes</Bi>}
      </div>

      {captainMode && !multi && !waiting && (
        <div style={{ fontSize:'clamp(13px, 1.9vh, 16px)', fontWeight:700, color:'#4B4B4B',
          textAlign:'center', lineHeight:1.4, maxWidth:480, flexShrink:0 }}>
          Their order will be served in few minutes
        </div>
      )}

      {multi && <KotList mk={mk} />}

      {/* Feedback belongs to the guest who ate the food. A captain rating
          their own service tells the caterer nothing. */}
      {!captainMode && (
        <>
          <div style={{ fontSize:'clamp(12px, 1.7vh, 15px)', fontWeight:700, color:'#6B6B6B',
            textAlign:'center', marginTop:'0.6vh', flexShrink:0 }}>
            <Bi en="How is your experience using the app?" stack>How is your experience using the app?</Bi>
          </div>

          {/* Faces with their names. An unlabelled face is a guess - the
              middle one especially - and this is the only feedback most
              guests will ever give, so it should mean what they intended.
              Labels come from SENTIMENT_CONFIG so this screen and the
              detailed feedback page can never drift apart. */}
          <div style={{ display:'flex', gap:'5vw', maxWidth:380, justifyContent:'center',
            flexShrink:0 }}>
            {Object.keys(SENTIMENT_CONFIG).map(key => {
              const cfg = SENTIMENT_CONFIG[key]
              return (
                <button key={key} onClick={() => pickFace(key)} disabled={saving}
                  style={{ background:'none', border:'none', padding:'4px 2px', cursor:'pointer',
                    display:'flex', flexDirection:'column', alignItems:'center', gap:5,
                    opacity: chosen && chosen !== key ? 0.35 : 1,
                    transform: chosen === key ? 'scale(1.12)' : 'scale(1)',
                    transition:'all 0.18s', WebkitTapHighlightColor:'transparent' }}>
                  <FaceSVG type={key} size={50} />
                  <span style={{ fontSize:'clamp(11px, 1.5vh, 14px)', fontWeight:800,
                    color: cfg.color, whiteSpace:'nowrap', letterSpacing:'0.2px' }}>
                    <Bi en={cfg.label} stack>{cfg.label}</Bi>
                  </span>
                </button>
              )
            })}
          </div>
        </>
      )}

      {/* Flashes for the same reason Order Now does on the menu - it is the
          action we want the guest to notice on a screen that otherwise
          looks finished. */}
      <style>{`
        .ss-fullh { height:100vh; height:100dvh; }
        /* The button itself is .ss-cta from index.css - the same amber fill
           and flash as Order Now. The near-black version that used to live
           here needed its own ring animation precisely because a dark button
           cannot flash visibly, which was the sign it did not belong. */
      `}</style>
      <button className="ss-cta"
        onClick={() => { if (!doneRef.current) { doneRef.current = true; onOrderAgain() } }}
        style={{ marginTop:'0.6vh', marginBottom:'0.4vh',
          padding:'clamp(11px, 1.6vh, 15px) 40px',
          fontSize:'clamp(14px, 2vh, 17px)', flexShrink:0 }}>
        {/* The same words in both apps. A captain reading "Next Table" had
            no reason to expect the table grid; "Place Another Order" is what
            they are about to do, and it is what the guest app already says. */}
        <Bi en="Place Another Order" stack>{'Place Another Order \u2192'}</Bi>
      </button>
    </div>
  )
}

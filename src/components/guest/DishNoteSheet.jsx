/* "+ Add note" on a dish (v2.22) - guest tablets and captain tablets.

   One sheet for the whole app, opened from the dish tile or from Your Order:
   one-tap notes (Jain, Less spicy...), a box for anything else, and a
   preview of exactly what the kitchen will read on the KOT (white on black,
   capitals, like the printed slip). Closing it in any way keeps what was
   chosen - nothing typed is ever lost; "Remove note" is the only way to
   take a note off.

   The keyboard: Chrome makes the page shorter by itself. Inside the tablet
   app (Android WebView) the keyboard is laid over the page and the page is
   not told, so here - as on the Maestro captain tablet - the sheet moves up
   until the box sits just above the keyboard, and comes back down after. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Bi, Loc } from '../MenuLang'
import { useLocal } from '../menuLangCtx'
import { notesFor, buildNote, readNote, hasForeignLetters, NOTE_MAX } from '../../lib/dishNote'

function useKeyboardLift(sheetRef) {
  const [lift, setLift] = useState(0)
  useEffect(() => {
    if (!window.matchMedia || !window.matchMedia('(pointer:coarse)').matches) return
    const vv = window.visualViewport
    let timers = []
    let h0 = window.innerHeight
    const inSheet = t => !!(t && sheetRef.current && sheetRef.current.contains(t))
    const isField = t => t && /^(INPUT|TEXTAREA)$/.test(t.tagName) && inSheet(t)
    const clear = () => { timers.forEach(clearTimeout); timers = [] }
    const place = t => {
      if (document.activeElement !== t) return
      const h = window.innerHeight
      // the browser told the page about the keyboard (page shorter, or visible area shorter): nothing to do
      if (h < h0 - 100 || (vv && vv.height < h - 100)) { setLift(0); return }
      setLift(Math.round(h * (h > window.innerWidth ? 0.34 : 0.55)))   // the Samsung keyboard, upright / sideways
      // the box and the buttons under it: in view at the bottom of the sheet
      setTimeout(() => { try { sheetRef.current.scrollTop = sheetRef.current.scrollHeight } catch { /* closed */ } }, 30)
    }
    const onIn = e => {
      if (!isField(e.target)) return
      clear()
      h0 = Math.max(h0, window.innerHeight)
      const t = e.target
      timers = [setTimeout(() => place(t), 380), setTimeout(() => place(t), 900)]
    }
    const onOut = () => {
      clear()
      timers = [setTimeout(() => { if (!isField(document.activeElement)) setLift(0) }, 160)]
    }
    document.addEventListener('focusin', onIn)
    document.addEventListener('focusout', onOut)
    return () => { clear(); document.removeEventListener('focusin', onIn); document.removeEventListener('focusout', onOut) }
  }, [sheetRef])
  return lift
}

export default function DishNoteSheet({ item, onSave, onClose }) {
  const L = useLocal()
  const chips = useMemo(() => notesFor(item?.name), [item?.name])
  const start = useMemo(() => readNote(item?.note, chips), [item?.note, chips])
  const [picked, setPicked] = useState(start.picked)
  const [typed, setTyped] = useState(start.typed)
  const sheetRef = useRef(null)
  const inputRef = useRef(null)
  const lift = useKeyboardLift(sheetRef)

  const note = buildNote(chips, picked, typed)
  // room left for typing once the chips are counted
  const chipLen = buildNote(chips, picked, '').length
  const room = Math.max(10, NOTE_MAX - chipLen - (chipLen ? 2 : 0))
  const foreign = hasForeignLetters(typed)
  const had = !!String(item?.note || '').trim()

  const finish = () => {
    try { inputRef.current?.blur() } catch { /* gone */ }
    if (note !== String(item?.note || '').trim()) onSave(note)
    onClose()
  }
  const remove = () => {
    try { inputRef.current?.blur() } catch { /* gone */ }
    setPicked(new Set()); setTyped('')
    onSave('')
    onClose()
  }
  const flip = c => setPicked(prev => { const n = new Set(prev); if (n.has(c)) n.delete(c); else n.add(c); return n })

  // the hardware / gesture Back closes the sheet the same way
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') finish() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (!item) return null
  const qty = Number(item.quantity) || 1
  return (
    <div data-testid="note-sheet" onClick={finish}
      style={{ position:'fixed', inset:0, zIndex:140, background:'rgba(26,10,10,0.55)' }}>
      <style>{`
        .ss-nchip { min-height:44px; padding:9px 16px; border-radius:999px; font-size:15px; font-weight:800;
          border:1.5px solid #E7D7BF; background:#fff; color:#3A2A1A; cursor:pointer; white-space:nowrap;
          display:inline-flex; align-items:center; gap:6px; -webkit-tap-highlight-color:transparent; }
        .ss-nchip.on { background:#1A0A0A; border-color:#1A0A0A; color:#fff; }
        .ss-ninput { width:100%; box-sizing:border-box; height:52px; border-radius:12px; border:2px solid #E7D7BF;
          padding:0 14px; font-size:16px; font-weight:700; color:#1A0A0A; outline:none; background:#FFFDF8; font-family:inherit; }
        .ss-ninput:focus { border-color:#E8890C; background:#fff; box-shadow:0 0 0 3px rgba(232,137,12,0.15); }
      `}</style>
      <div ref={sheetRef} onClick={e => e.stopPropagation()}
        style={{ position:'absolute', left:0, right:0, bottom:lift, margin:'0 auto', maxWidth:680,
          maxHeight:`calc(100vh - ${lift + 12}px)`, overflowY:'auto', boxSizing:'border-box',
          background:'#fff', borderRadius: lift ? 22 : '22px 22px 0 0', boxShadow:'0 -10px 40px rgba(0,0,0,0.25)',
          padding:'14px 20px calc(18px + env(safe-area-inset-bottom))', transition:'bottom .15s ease-out' }}>
        <div style={{ width:40, height:4, background:'#E5E7EB', borderRadius:999, margin:'0 auto 12px' }} />

        <div style={{ display:'flex', alignItems:'flex-start', gap:12, marginBottom:14 }}>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontSize:12, fontWeight:900, letterSpacing:'1px', color:'#C06A00', textTransform:'uppercase', marginBottom:3 }}>
              ✎ <Bi en="Note for the kitchen">Note for the kitchen</Bi>
            </div>
            <div style={{ fontSize:19, fontWeight:900, color:'#1A0A0A', lineHeight:1.25, overflowWrap:'anywhere' }}>
              {item.name}{qty > 1 ? <span style={{ color:'#9A5B00', fontWeight:800 }}>{' × ' + qty}</span> : null}
            </div>
            <Loc text={L.dish(item)} block style={{ fontSize:15, fontWeight:800, color:'#7A4A00', lineHeight:1.4 }} />
            {qty > 1 && <div style={{ fontSize:12.5, color:'#888', fontWeight:600, marginTop:2 }}>The note is for all {qty} plates. For one plate only, write it: “1 less spicy”.</div>}
          </div>
          <button onClick={finish} aria-label="Close"
            style={{ background:'#1A0A0A', border:'none', borderRadius:999, width:40, height:40, flexShrink:0,
              fontSize:19, fontWeight:800, color:'#fff', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>✕</button>
        </div>

        <div style={{ display:'flex', flexWrap:'wrap', gap:8, marginBottom:16 }}>
          {chips.map(c => {
            const on = picked.has(c)
            return (
              <button key={c} type="button" className={'ss-nchip' + (on ? ' on' : '')} data-chip={c}
                onMouseDown={e => e.preventDefault()} onClick={() => flip(c)}>
                {on ? '✓' : '+'} {c}
              </button>
            )
          })}
        </div>

        <div style={{ fontSize:13, fontWeight:800, color:'#555', marginBottom:6, display:'flex', justifyContent:'space-between' }}>
          <span>Anything else?</span>
          <span style={{ color: typed.length >= room ? '#C2410C' : '#AAA', fontWeight:700 }}>{typed.length}/{room}</span>
        </div>
        <input ref={inputRef} className="ss-ninput" data-testid="note-input" value={typed} maxLength={room}
          enterKeyHint="done" autoComplete="off" autoCorrect="on" spellCheck={false}
          onChange={e => setTyped(e.target.value.slice(0, room))}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); finish() } }}
          placeholder="Type here, e.g. no tomato, sauce on the side" />
        {foreign && (
          <div data-testid="note-english" style={{ marginTop:8, background:'#FEF3C7', border:'1px solid #FCD34D', borderRadius:10,
            padding:'8px 12px', fontSize:13, fontWeight:700, color:'#92400E', lineHeight:1.45 }}>
            <Bi en="Please type in English">Please type in English</Bi> - the kitchen slip prints English letters only.
          </div>
        )}

        {note && (
          <div style={{ marginTop:14 }}>
            <div style={{ fontSize:11, fontWeight:800, color:'#999', letterSpacing:'0.6px', textTransform:'uppercase', marginBottom:5 }}>The kitchen will read</div>
            <div data-testid="note-preview" style={{ background:'#000', color:'#fff', borderRadius:6, padding:'8px 12px',
              fontSize:16, fontWeight:900, letterSpacing:'0.3px', lineHeight:1.35, overflowWrap:'anywhere' }}>
              NOTE: {note.toUpperCase()}
            </div>
          </div>
        )}

        <div style={{ display:'flex', alignItems:'center', gap:10, marginTop:18 }}>
          {(had || note) && (
            <button type="button" onMouseDown={e => e.preventDefault()} onClick={remove} data-testid="note-remove"
              style={{ flexShrink:0, background:'#fff', color:'#B91C1C', border:'1.5px solid #FECACA', borderRadius:13,
                padding:'14px 16px', fontSize:15, fontWeight:800, cursor:'pointer' }}>
              <Bi en="Remove note" stack>Remove note</Bi>
            </button>
          )}
          <button type="button" onMouseDown={e => e.preventDefault()} onClick={finish} data-testid="note-save"
            style={{ flex:1, background:'#E8890C', color:'#fff', border:'none', borderRadius:13, padding:'15px 18px',
              fontSize:17, fontWeight:900, cursor:'pointer' }}>
            {note ? <Bi en="Save note" stack>✓ Save note</Bi> : <Bi en="Close" stack>Close</Bi>}
          </button>
        </div>
      </div>
    </div>
  )
}

/* Under a dish (tile or Your Order): "+ Add note", or the note itself white on
   black - the way the kitchen will see it - which opens the sheet again.
   size 'tile' fills the tile's width; 'line' sits under a dish in Your Order. */
export function NoteLine({ note, onOpen, size = 'line' }) {
  const n = String(note || '').trim()
  const full = size === 'tile'
  if (!n) return (
    <button type="button" data-testid="add-note" onClick={e => { e.stopPropagation(); onOpen() }}
      style={{ width: full ? '100%' : 'auto', minHeight:36, marginTop:7, padding:'6px 14px', borderRadius:10,
        border:'1.5px dashed #E8890C', background:'#FFFBF3', color:'#B25F00', fontSize:13.5, fontWeight:800,
        cursor:'pointer', display:'inline-flex', alignItems:'center', justifyContent:'center', gap:6 }}>
      <span style={{ fontSize:16, lineHeight:1 }}>+</span> <Bi en="Add note">Add note</Bi>
    </button>
  )
  return (
    <button type="button" data-testid="note-on" onClick={e => { e.stopPropagation(); onOpen() }} title="Change the note"
      style={{ width: full ? '100%' : 'auto', maxWidth:'100%', minHeight:36, marginTop:7, padding:'6px 10px', borderRadius:8,
        border:'none', background:'#1A0A0A', color:'#fff', fontSize:13, fontWeight:900, cursor:'pointer', textAlign:'left',
        display:'flex', alignItems:'center', gap:8, boxSizing:'border-box' }}>
      <span style={{ flex:1, minWidth:0, overflow:'hidden', display:'-webkit-box', WebkitLineClamp:2, WebkitBoxOrient:'vertical',
        lineHeight:1.3, overflowWrap:'anywhere', letterSpacing:'0.2px' }}>✎ {n}</span>
      <span style={{ flexShrink:0, fontSize:11, fontWeight:800, color:'#F5B640' }}>Edit</span>
    </button>
  )
}

/* A sent dish's note, read-only (Track, My Orders, History): white on black */
export function NoteTag({ note, style }) {
  const n = String(note || '').trim()
  if (!n) return null
  return (
    <span data-testid="note-tag" style={{ display:'inline-block', marginTop:3, background:'#1A0A0A', color:'#fff', borderRadius:5,
      padding:'1px 7px', fontSize:11.5, fontWeight:900, lineHeight:1.45, overflowWrap:'anywhere', ...style }}>✎ {n}</span>
  )
}

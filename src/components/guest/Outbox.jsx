import { useEffect, useState } from 'react'
import { flushOrderQueue, watchPending } from '../../lib/offlineQueue'

/* v2.31: orders this tablet could not send yet (lib/offlineQueue), on every screen of the
   captain until they are out. They go by themselves: tried again every 4 seconds, always
   with the order's own id, so never twice. */
export function usePending() {
  const [list, setList] = useState([])
  useEffect(() => watchPending(setList), [])
  const some = list.length > 0
  useEffect(() => {
    if (!some) return
    const t = setInterval(() => flushOrderQueue(), 4000)
    return () => clearInterval(t)
  }, [some])
  return list
}

export default function Outbox({ eventId }) {
  const all = usePending()
  const [, tick] = useState(0)
  const list = all.filter(o => !eventId || o.event_id === eventId)
  const some = list.length > 0
  useEffect(() => { if (!some) return; const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t) }, [some])
  if (!some) return null
  const table = o => (o.table_number != null ? 'table ' + o.table_number : 'this table')
  const full = list.filter(o => o.lastReason === 'LIMIT')
  const wait = list.filter(o => o.lastReason !== 'LIMIT')
  const secs = Math.max(0, Math.round((Date.now() - Math.min(...list.map(o => o.queuedAt || Date.now()))) / 1000))
  const since = secs < 60 ? secs + ' s' : Math.floor(secs / 60) + ' min'
  return (
    <div role="alert" data-testid="outbox" style={{ position:'fixed', top:0, left:0, right:0, zIndex:130, background: secs > 60 ? '#B91C1C' : '#B45309', color:'#fff',
      padding:'10px 16px', fontSize:15, fontWeight:800, lineHeight:1.45, textAlign:'center', boxShadow:'0 4px 16px rgba(0,0,0,0.35)' }}>
      {wait.length > 0 && <div>⏳ NOT SENT YET: order for {wait.map(table).join(', ')} ({since}). It goes by itself when the Wi-Fi answers. Do not enter it again.</div>}
      {full.length > 0 && <div>⏳ {full.map(table).join(', ')}: at the order limit. The order goes by itself when an earlier one is delivered.</div>}
    </div>
  )
}

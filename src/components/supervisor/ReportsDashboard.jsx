import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { isLaptopOrigin } from '../../lib/serverSwitch'
import CloudUploadPanel from './CloudUploadPanel'

// datetime-local value <-> ISO time
const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16) }
const fromLocalInput = v => (v ? new Date(v).toISOString() : null)

// The cloud answers at most 1,000 rows at a time: a big event has more orders than that
async function everyRow(build) {
  const data = []
  for (let from = 0; ; from += 1000) {
    const { data: page, error } = await build().range(from, from + 999)
    if (error) return { data: null, error }
    data.push(...(page || []))
    if (!page || page.length < 1000) return { data, error: null }
  }
}

export default function ReportsDashboard({ eventData: defaultEvent, onEventChange }) {
  const [allEvents, setAllEvents] = useState([])
  const [selectedEventId, setSelectedEventId] = useState(defaultEvent?.id||null)
  const [eventData, setEventData] = useState(defaultEvent)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [loadErr, setLoadErr] = useState('')
  // The standard report (same numbers as the PDF), optionally from / to a time
  const [glance, setGlance] = useState(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfMsg, setPdfMsg] = useState('')
  const [raw, setRaw] = useState(null)

  useEffect(() => {
    supabase.from('events').select('*').order('created_at',{ascending:false}).then(({data}) => {
      setAllEvents(data||[])
      if (!selectedEventId && data?.length) {
        const active = data.find(e=>!e.is_closed) || data[0]
        setSelectedEventId(active.id)
        setEventData(active)
      }
    })
  }, [])

  useEffect(() => {
    if (selectedEventId) loadReport(selectedEventId)
  }, [selectedEventId])

  // Every row of the event (paged), for the at-a-glance numbers and the PDF.
  async function loadStandard(evId) {
    setGlance(null); setRaw(null); setPdfMsg('')
    try {
      const { loadReportData, computeReport } = await import('../../lib/eventReport')
      const d = await loadReportData(supabase, evId)
      setRaw(d)
      setGlance(computeReport(d, { from: fromLocalInput(from), to: fromLocalInput(to) }).headline)
    } catch (e) { setPdfMsg('Could not read the event: ' + (e.message || e)) }
  }

  useEffect(() => {
    if (!raw) return
    let alive = true
    import('../../lib/eventReport').then(({ computeReport }) => {
      if (alive) setGlance(computeReport(raw, { from: fromLocalInput(from), to: fromLocalInput(to) }).headline)
    })
    return () => { alive = false }
  }, [from, to, raw])

  async function downloadPdf() {
    if (!selectedEventId || pdfBusy) return
    setPdfBusy(true); setPdfMsg('Making the report…')
    try {
      const [{ loadReportData, computeReport }, { downloadEventReport }] = await Promise.all([
        import('../../lib/eventReport'), import('../../lib/eventReportPdf'),
      ])
      const d = await loadReportData(supabase, selectedEventId) // fresh: the latest orders
      setRaw(d)
      const R = computeReport(d, { from: fromLocalInput(from), to: fromLocalInput(to) })
      const doc = await downloadEventReport(R, { source: isLaptopOrigin() ? 'laptop' : 'cloud' })
      setPdfMsg(`Downloaded: ${doc.getNumberOfPages()} pages, ${R.headline.received} orders. Look in the Downloads folder.`)
    } catch (e) {
      setPdfMsg('Could not make the PDF: ' + (e.message || e))
    }
    setPdfBusy(false)
  }

  async function loadReport(evId) {
    setLoading(true); setData(null); setLoadErr('')
    loadStandard(evId)
    const ev = allEvents.find(e=>e.id===evId) || eventData
    setEventData(ev)
    const [ordersRes, sosRes, fbRes, waitersRes] = await Promise.all([
      everyRow(() => supabase.from('orders').select('*, tables(table_number), order_items(quantity, menu_items(name)), captains(name)').eq('event_id', evId).order('created_at').order('id')),
      supabase.from('sos_requests').select('*, tables(table_number), waiters(name), sos_request_items(item_name, quantity)').eq('event_id', evId),
      supabase.from('feedback').select('*, tables(table_number)').eq('event_id', evId),
      supabase.from('waiters').select('*').eq('event_id', evId)
    ])
    // v2.32: no answer is not an event without orders
    if (ordersRes.error) {
      setLoadErr('The orders of this event could not be loaded. This is not an empty event. Tap Try again.')
      setLoading(false)
      return
    }
    const orders = ordersRes.data||[]; const sos = sosRes.data||[]; const fb = fbRes.data||[]; const ws = waitersRes.data||[]
    const tableMap = {}
    orders.forEach(o => {
      const t = o.tables?.table_number||'?'
      if (!tableMap[t]) tableMap[t] = { table:t, orders:0, items:0, delivered:0, cancelled:0, waiter:null }
      tableMap[t].orders++
      if (o.status==='delivered') tableMap[t].delivered++
      if (o.status==='cancelled') tableMap[t].cancelled++
      o.order_items?.forEach(oi => { tableMap[t].items += oi.quantity })
    })
    // Link waiters to tables
    ws.forEach(w => {
      if (!w.table_numbers) return
      w.table_numbers.split(',').forEach(tStr => {
        const t = tStr.trim().replace(/[^0-9]/g,'')
        if (t && tableMap[t]) tableMap[t].waiter = w.name + (w.mobile ? ' ('+w.mobile+')' : '')
      })
    })
    const itemMap = {}
    orders.forEach(o => o.order_items?.forEach(oi => {
      const n = oi.menu_items?.name||'?'
      // a dish cancelled in full keeps its line with quantity 0: not an item served
      if (!oi.quantity) return
      if (!itemMap[n]) itemMap[n] = { name:n, qty:0 }
      itemMap[n].qty += oi.quantity
    }))
    // Orders per captain. Empty on a self-service event, so the card and
    // the report section below it simply do not render there.
    const captainMap = {}
    orders.forEach(o => {
      const n = o.captains?.name
      if (!n) return
      if (!captainMap[n]) captainMap[n] = { name:n, orders:0, items:0, delivered:0, cancelled:0 }
      captainMap[n].orders++
      if (o.status==='delivered') captainMap[n].delivered++
      if (o.status==='cancelled') captainMap[n].cancelled++
      o.order_items?.forEach(oi => { captainMap[n].items += oi.quantity })
    })
    const delivered = orders.filter(o=>o.status==='delivered').length
    const cancelled = orders.filter(o=>o.status==='cancelled').length
    const active = orders.filter(o=>!['delivered','cancelled'].includes(o.status)).length
    const avgRating = fb.length ? (fb.reduce((s,f)=>s+(f.rating||0),0)/fb.length).toFixed(1) : null
    setData({ orders, sos, fb, ws, stats:{ total:orders.length, delivered, cancelled, active }, tableStats:Object.values(tableMap).sort((a,b)=>a.table-b.table), itemStats:Object.values(itemMap).sort((a,b)=>b.qty-a.qty), captainStats:Object.values(captainMap).sort((a,b)=>b.orders-a.orders), avgRating })
    setLoading(false)
  }

  async function exportCSV() {
    if (!data) return
    // Fetch full order details for rich export
    const { data: orders, error: oErr } = await everyRow(() => supabase
      .from('orders')
      .select('id,status,created_at,delivered_at,assigned_at,tables(table_number),captains(name),waiters(name),order_items(*,menu_items(name,is_veg,is_live_counter))')
      .eq('event_id', selectedEventId)
      .order('created_at', { ascending: true }).order('id'))
    if (oErr) { alert('The file was not made: ' + oErr.message + '\n\nTry again.'); return }

    // One KOT per course / category: part of an order can be delivered and part
    // cancelled, so each dish line also gets its own KOT's number and status
    // (the order's Status alone said "delivered" for dishes that were cancelled).
    const kots = []
    for (let from = 0; from < 20000; from += 1000) {
      const { data: page, error } = await supabase.from('kots')
        .select('order_id,kot_no,status,items,waiter_label,delivered_at,created_at')
        .eq('event_id', selectedEventId).eq('kind', 'order')
        .order('created_at', { ascending: true }).order('id').range(from, from + 999)
      if (error || !page?.length) break
      kots.push(...page)
      if (page.length < 1000) break
    }
    const kotsByOrder = {}
    kots.forEach(k => { (kotsByOrder[k.order_id] = kotsByOrder[k.order_id] || []).push(k) })
    const kotFor = (orderId, dish) => {
      const list = kotsByOrder[orderId] || []
      const has = k => (Array.isArray(k.items) ? k.items : []).some(i => String(i?.name || '').replace(/ \[LIVE\]$/, '') === dish)
      // a KOT the desk worked on comes before one still open
      return list.find(k => has(k) && k.status !== 'open') || list.find(has) || null
    }
    const fmt = t => t ? new Date(t).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',hour12:true}) : ''

    // Qty = still coming / served; Cancelled Qty = dishes cancelled from the order (guest, captain or desk)
    const rows = [['Order ID','Table No','Captain','Waiter','Status','Item Name','Veg/Non-Veg','Live Counter','Qty','Cancelled Qty','Cancelled By','Order Time','Delivered Time','Duration (mins)','KOT No','Dish Status','KOT Waiter','KOT Delivered Time']]
    ;(orders||[]).forEach(o => {
      const tableNum = o.tables?.table_number || ''
      const waiter = o.waiters?.name || ''
      const captain = o.captains?.name || ''
      const orderTime = o.created_at ? new Date(o.created_at).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',hour12:true}) : ''
      const deliveredTime = o.delivered_at ? new Date(o.delivered_at).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',hour12:true}) : ''
      const duration = (o.delivered_at && o.assigned_at) ? Math.round((new Date(o.delivered_at)-new Date(o.assigned_at))/60000) : ''
      const orderId = '#'+o.id.slice(-6).toUpperCase()
      if (o.order_items?.length) {
        o.order_items.forEach(oi => {
          const k = kotFor(o.id, oi.menu_items?.name || '')
          rows.push([
            orderId, tableNum, captain, waiter, o.status,
            oi.menu_items?.name||'',
            oi.menu_items?.is_veg ? 'Veg' : 'Non-Veg',
            oi.menu_items?.is_live_counter ? 'Yes' : 'No',
            oi.quantity,
            oi.cancelled_qty || 0,
            oi.cancelled_qty ? (oi.cancelled_by || '') : '',
            orderTime, deliveredTime, duration,
            // a dish cancelled in full (v2.19) is cancelled whatever its KOT or order says
            k?.kot_no || '', (!oi.quantity && oi.cancelled_qty && o.status !== 'cancelled') ? 'cancelled' : (k?.status || o.status),
            k?.waiter_label || '', fmt(k?.delivered_at)
          ])
        })
      } else {
        rows.push([orderId, tableNum, captain, waiter, o.status, '', '', '', '', '', '', orderTime, deliveredTime, duration, '', o.status, '', ''])
      }
    })

    const csv = rows.map(r => r.map(v => '"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n')
    const blob = new Blob([csv],{type:'text/csv'})
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href=url
    a.download=(eventData?.name||'report')+'_detailed_'+new Date().toISOString().slice(0,10)+'.csv'
    a.click(); URL.revokeObjectURL(url)
  }

  const CARDS = data ? [
    { label:'Total Orders', value:data.stats.total, color:'#2563EB', bg:'#EFF6FF' },
    { label:'Delivered',    value:data.stats.delivered, color:'#16A34A', bg:'#F0FDF4' },
    { label:'Active',       value:data.stats.active, color:'#D97706', bg:'#FEF3C7' },
    { label:'Cancelled',    value:data.stats.cancelled, color:'#DC2626', bg:'#FEF2F2' },
    { label:'SOS Requests', value:data.sos.length, color:'#0891B2', bg:'#ECFEFF' },
    { label:'Avg Rating',   value:data.avgRating?data.avgRating+'★':'N/A', color:'#7C3AED', bg:'#F5F3FF' },
  ] : []

  return (
    <div>
      <CloudUploadPanel />
      {/* Event selector */}
      <div style={{ background:'#fff',borderRadius:16,padding:'14px 16px',marginBottom:16,boxShadow:'var(--shadow)' }}>
        <div style={{ fontSize:13,fontWeight:700,color:'var(--ink2)',marginBottom:8 }}>Select Event for Report</div>
        <select value={selectedEventId||''} onChange={e => setSelectedEventId(e.target.value)}
          style={{ width:'100%',border:'1.5px solid var(--line)',borderRadius:10,padding:'10px 14px',fontSize:14,fontFamily:'Manrope',outline:'none',background:'#fff' }}>
          <option value="">Choose an event...</option>
          {allEvents.map(ev => <option key={ev.id} value={ev.id}>{ev.name} — {new Date(ev.date).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'})} {ev.is_closed?'(Closed)':'(Active)'}</option>)}
        </select>
      </div>

      {loading && <div style={{ textAlign:'center',padding:60,color:'var(--ink2)' }}>Loading report...</div>}
      {loadErr && !loading && (
        <div role="alert" data-testid="report-error" style={{ display:'flex',alignItems:'center',gap:12,flexWrap:'wrap',background:'#FEF2F2',border:'1.5px solid #FCA5A5',borderRadius:12,padding:'12px 16px',margin:'12px 0',color:'#991B1B',fontSize:14,fontWeight:700 }}>
          <span style={{ flex:1,minWidth:220 }}>⚠️ {loadErr}</span>
          <button onClick={() => loadReport(selectedEventId)} style={{ border:'none',borderRadius:9,background:'#991B1B',color:'#fff',padding:'8px 16px',fontSize:13.5,fontWeight:800,cursor:'pointer' }}>Try again</button>
        </div>
      )}

      {data && eventData && (
        <>
          {/* Event info */}
          <div style={{ background:'#fff',borderRadius:16,padding:'14px 18px',marginBottom:16,boxShadow:'var(--shadow)' }}>
            <div style={{ display:'flex',justifyContent:'space-between',alignItems:'flex-start' }}>
              <div>
                <div style={{ fontWeight:800,fontSize:18,marginBottom:4 }}>{eventData.name}</div>
                {eventData.venue && <div style={{ fontSize:13,color:'var(--ink2)' }}>📍 {eventData.venue}</div>}
                {eventData.date && <div style={{ fontSize:13,color:'var(--ink2)' }}>📅 {new Date(eventData.date).toLocaleDateString('en-IN',{day:'numeric',month:'long',year:'numeric'})}</div>}
                {eventData.catering_company && <div style={{ fontSize:13,color:'var(--ink2)' }}>🍽️ {eventData.catering_company}</div>}
                {eventData.number_of_tables && <div style={{ fontSize:13,color:'var(--ink2)' }}>🪑 {eventData.number_of_tables} tables</div>}
              </div>
              <div style={{ display:'flex',flexDirection:'column',gap:8 }}>
                <button onClick={downloadPdf} disabled={pdfBusy} data-testid="report-pdf" style={{ background:'var(--ink)',color:'#fff',border:'none',borderRadius:10,padding:'8px 14px',fontSize:13,fontWeight:700,opacity:pdfBusy?0.6:1 }}>{pdfBusy ? '⏳ Making PDF…' : '📄 Download PDF report'}</button>
                <button onClick={exportCSV} style={{ background:'#F0FDF4',border:'1px solid #BBF7D0',color:'#16A34A',borderRadius:10,padding:'8px 14px',fontSize:13,fontWeight:700 }}>📊 CSV</button>
                <button onClick={() => loadReport(selectedEventId)} style={{ background:'var(--bg)',border:'1px solid var(--line)',borderRadius:10,padding:'8px 14px',fontSize:13,fontWeight:600 }}>↻ Refresh</button>
              </div>
            </div>
          </div>

          {/* The standard report: the same numbers as the PDF */}
          <div style={{ background:'#fff',borderRadius:16,padding:'14px 16px',marginBottom:16,boxShadow:'var(--shadow)' }} data-testid="report-glance">
            <div style={{ display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8 }}>
              <div style={{ fontWeight:800,fontSize:16 }}>At a glance <span style={{ fontWeight:600,fontSize:12,color:'var(--ink2)' }}>(same numbers as the PDF report)</span></div>
              <div style={{ display:'flex',gap:8,alignItems:'center',flexWrap:'wrap',fontSize:12,color:'var(--ink2)' }}>
                Orders from <input type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} data-testid="report-from" style={{ border:'1px solid var(--line)',borderRadius:8,padding:'4px 6px',fontSize:12 }} />
                to <input type="datetime-local" value={to} onChange={e => setTo(e.target.value)} style={{ border:'1px solid var(--line)',borderRadius:8,padding:'4px 6px',fontSize:12 }} />
                {(from || to) && <button onClick={() => { setFrom(''); setTo('') }} style={{ border:'1px solid var(--line)',background:'#fff',borderRadius:8,padding:'4px 8px',fontSize:12 }}>All</button>}
                {glance?.first && !from && <button onClick={() => setFrom(toLocalInput(glance.first))} style={{ border:'none',background:'none',color:'#2563EB',fontSize:12,fontWeight:700 }}>set a start time…</button>}
              </div>
            </div>
            {!glance ? <div style={{ fontSize:13,color:'var(--ink2)',marginTop:8 }}>{pdfMsg || 'Counting…'}</div> : (
              <div style={{ display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(120px,1fr))',gap:8,marginTop:10 }}>
                {[['Orders received', glance.received, '#1F2A44'], ['Accepted', glance.accepted, '#2563EB'], ['Delivered', glance.delivered, '#16A34A'],
                  ['Cancelled', glance.cancelled, '#DC2626'], ['Still open', glance.open, '#D97706'], ['Plates served', glance.platesServed, '#16A34A'],
                  ['Plates cancelled', glance.platesCancelled, '#DC2626'], ['KOTs', glance.kots, '#1F2A44'],
                  ['Typical wait', glance.wait.median == null ? '-' : (glance.wait.median < 10 ? glance.wait.median.toFixed(1) : Math.round(glance.wait.median)) + ' min', '#1F2A44'],
                  ['Within 5 min', glance.wait.within5 == null ? '-' : Math.round(glance.wait.within5 * 100) + '%', '#16A34A']].map(([l, v, c]) => (
                  <div key={l} style={{ background:'#FAF8F2',borderRadius:10,padding:'8px 10px' }}>
                    <div style={{ fontSize:20,fontWeight:800,color:c }}>{v}</div>
                    <div style={{ fontSize:11,color:'var(--ink2)',fontWeight:600 }}>{l}</div>
                  </div>
                ))}
              </div>
            )}
            {glance?.excluded > 0 && <div style={{ fontSize:12,color:'var(--ink2)',marginTop:6 }}>{glance.excluded} order(s) outside the chosen time are left out.</div>}
            {pdfMsg && glance && <div style={{ fontSize:12.5,fontWeight:700,marginTop:8,color: pdfMsg.startsWith('Could') ? '#B91C1C' : '#15803D' }} data-testid="report-msg">{pdfMsg}</div>}
          </div>

          {/* Stats */}
          <div style={{ display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:10,marginBottom:16 }}>
            {CARDS.map(c => <div key={c.label} style={{ background:c.bg,borderRadius:14,padding:'14px 16px' }}><div style={{ fontSize:26,fontWeight:800,color:c.color }}>{c.value}</div><div style={{ fontSize:11,color:'var(--ink2)',fontWeight:600,marginTop:2 }}>{c.label}</div></div>)}
          </div>

          {/* Table stats */}
          <div style={{ background:'#fff',borderRadius:16,padding:16,marginBottom:16,boxShadow:'var(--shadow)' }}>
            <div style={{ fontWeight:800,fontSize:16,marginBottom:12 }}>Table-wise Summary</div>
            {data.tableStats.length===0 ? <div style={{ color:'var(--ink2)',fontSize:13 }}>No orders yet</div>
            : data.tableStats.map(t => (
              <div key={t.table} style={{ padding:'10px 0',borderBottom:'1px solid var(--line)' }}>
                <div style={{ display:'flex',justifyContent:'space-between',alignItems:'center' }}>
                  <div style={{ fontWeight:700,fontSize:15 }}>Table {t.table}</div>
                  <div style={{ display:'flex',gap:10,fontSize:13 }}>
                    <span><strong style={{ color:'var(--ink)' }}>{t.orders}</strong> orders</span>
                    <span style={{ color:'#16A34A',fontWeight:700 }}>✓{t.delivered}</span>
                    {t.cancelled>0 && <span style={{ color:'#DC2626',fontWeight:700 }}>✗{t.cancelled}</span>}
                  </div>
                </div>
                {t.waiter && <div style={{ fontSize:12,color:'#2563EB',marginTop:3 }}>👤 Waiter: {t.waiter}</div>}
              </div>
            ))}
          </div>

          {/* Captain-wise. Only rendered when the event actually had
              captains, so a self-service report is unchanged. */}
          {data.captainStats?.length > 0 && (
            <div style={{ background:'#fff',borderRadius:16,padding:16,marginBottom:16,boxShadow:'var(--shadow)' }}>
              <div style={{ fontWeight:800,fontSize:16,marginBottom:12 }}>Captain-wise Summary</div>
              {data.captainStats.map(c => (
                <div key={c.name} style={{ display:'flex',justifyContent:'space-between',alignItems:'center',padding:'10px 0',borderBottom:'1px solid var(--line)' }}>
                  <div style={{ fontWeight:700,fontSize:15 }}>🧑 {c.name}</div>
                  <div style={{ display:'flex',gap:10,fontSize:13 }}>
                    <span><strong style={{ color:'var(--ink)' }}>{c.orders}</strong> orders</span>
                    <span style={{ color:'var(--ink2)' }}>{c.items} items</span>
                    <span style={{ color:'#16A34A',fontWeight:700 }}>✓{c.delivered}</span>
                    {c.cancelled>0 && <span style={{ color:'#DC2626',fontWeight:700 }}>✗{c.cancelled}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Top dishes */}
          <div style={{ background:'#fff',borderRadius:16,padding:16,marginBottom:16,boxShadow:'var(--shadow)' }}>
            <div style={{ fontWeight:800,fontSize:16,marginBottom:12 }}>Most Ordered Dishes</div>
            {data.itemStats.length===0 ? <div style={{ color:'var(--ink2)',fontSize:13 }}>No data</div>
            : data.itemStats.map((item,i) => (
              <div key={item.name} style={{ display:'flex',justifyContent:'space-between',alignItems:'center',padding:'10px 0',borderBottom:'1px solid var(--line)' }}>
                <div style={{ display:'flex',alignItems:'center',gap:10 }}>
                  <div style={{ width:24,height:24,borderRadius:'50%',background:i<3?'#E8890C':'var(--bg)',display:'flex',alignItems:'center',justifyContent:'center',fontSize:12,fontWeight:800,color:i<3?'#fff':'var(--ink2)' }}>{i+1}</div>
                  <span style={{ fontWeight:600,fontSize:14 }}>{item.name}</span>
                </div>
                <div style={{ fontWeight:800,fontSize:16,color:'#E8890C' }}>{item.qty}x</div>
              </div>
            ))}
          </div>

          {/* SOS */}
          <div style={{ background:'#fff',borderRadius:16,padding:16,marginBottom:16,boxShadow:'var(--shadow)' }}>
            <div style={{ fontWeight:800,fontSize:16,marginBottom:12 }}>Service Requests ({data.sos.length})</div>
            {data.sos.length===0 ? <div style={{ color:'var(--ink2)',fontSize:13 }}>No SOS requests</div>
            : data.sos.map((s,i) => (
              <div key={i} style={{ padding:'10px 0',borderBottom:'1px solid var(--line)',fontSize:13 }}>
                <div style={{ display:'flex',justifyContent:'space-between',alignItems:'center' }}>
                  <span style={{ fontWeight:600,textTransform:'capitalize' }}>{s.request_type?.replace(/_/g,' ')}</span>
                  <span style={{ color:'var(--ink2)' }}>Table {s.tables?.table_number ?? s.table_number ?? '?'} · {new Date(s.created_at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}{s.waiters?.name ? ' · ' + s.waiters.name : ''}</span>
                  <span style={{ fontWeight:700,color:s.status==='resolved'?'#16A34A':s.status==='acknowledged'?'#D97706':'#DC2626' }}>{s.status}</span>
                </div>
                {/* What the table actually asked for - a bare type tells the
                    caterer nothing useful after the event. */}
                {s.sos_request_items?.length > 0 && (
                  <div style={{ marginTop:6,display:'flex',flexWrap:'wrap',gap:6 }}>
                    {s.sos_request_items.map((li,j) => (
                      <span key={j} style={{ background:'#FFF7ED',border:'1px solid #FED7AA',
                        color:'#9A3412',borderRadius:999,padding:'2px 10px',fontSize:12,fontWeight:700 }}>
                        {li.item_name} ×{li.quantity}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Feedback moved to dedicated Feedback tab */}
        </>
      )}
    </div>
  )
}

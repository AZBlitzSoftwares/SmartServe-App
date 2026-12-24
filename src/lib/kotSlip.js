/* The KOT slip (80 mm paper, Epson TM-m30III), printed through a small window that
   the browser prints straight away (the desk's Chrome runs with --kiosk-printing, so
   no print dialog). Moved out of KOTDashboard so that the automatic waiter
   assignment prints the very same slip as a person assigning by hand.

   isHelp only swaps the "Order:" label for "Help:". The slip layout, width and
   margins are deliberately identical so the printer setup and the waiters' habits
   stay unchanged.

   opts.quiet: no alert when the browser blocks the print window (the automatic
   assignment runs without anyone at the screen; it shows the problem itself).
   Returns false when the window was blocked, true otherwise.

   opts.win / opts.done: print from this window (a frame of the page, printKotHere)
   instead of a pop-up; done() is called once the slip is sent. */
// Text typed on a tablet (a dish note) goes into the slip's HTML: shown as text, never as markup
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

/* The slip as a page of its own (also what the virtual printers of a station show). */
export function kotSlipHtml(order, isHelp, eventName) {
  eventName = eventName || 'Event'
  // only what is still coming: a dish cancelled in full keeps its line with quantity 0
  // (db/2026-12-01_item_cancel.sql); help lines may have no quantity at all
  if (!isHelp && Array.isArray(order?.order_items) && order.order_items.some(i => i && i.quantity === 0)) {
    order = { ...order, order_items: order.order_items.filter(i => i && i.quantity !== 0) }
  }
  const tableNum = order.tables?.table_number || '?'
  const waiterName = order.waiters?.name || (order.waiter_id ? 'Assigned' : 'Unassigned')
  // Empty on a self-service event, which is what keeps the slip layout
  // identical to the one the waiters already know.
  const captainName = order.captains?.name || ''
  // The slip shows the NUMBER, because that is what gets called across a
  // hall and what the supervisor matches against the waiter strip.
  // Names are stored as "Raju (07)" or bare "07"; take the bracketed part
  // when there is one, otherwise print whatever is there.
  const wRaw = order.waiters?.name || ''
  const wNum = wRaw.match(/\(([^)]+)\)\s*$/)
  const waiterLabel = wRaw ? (wNum ? wNum[1] : wRaw) : ''
  // v2.23: the waiter is small, plain text in the bottom-right corner. It used to be a
  // big box like the table's, and runners mixed the two numbers up. Not printed when
  // no waiter is assigned yet.
  const waiterSmall = waiterLabel ? `<span class="waiter-small">Waiter ${esc(waiterLabel)}</span>` : ''
  // v2.23: the table number is the biggest thing on the slip; long table names step down
  const tableLen = String(tableNum).length
  const tablePt = tableLen <= 3 ? 56 : tableLen <= 5 ? 44 : tableLen <= 8 ? 32 : 24
  const orderId = '#' + order.id.slice(-6).toUpperCase()
  // The number the slip is found by - the KOT number, or on an event that prints
  // one slip per order (no KOT numbers) the order number - white on black at the
  // top of the slip. v2.23: printed once (it was at the bottom too). Help slips
  // have none.
  const idLabel = order.kotNo ? 'KOT NO.' : isHelp ? '' : 'ORDER NO.'
  const idNum = order.kotNo || (isHelp ? '' : orderId.slice(1))
  // 40pt fits CH-1023 on 80 mm paper; longer numbers (CH-10234, ABCD-99999) step down
  const idPt = String(idNum).length <= 7 ? 40 : String(idNum).length <= 9 ? 32 : 26
  const idBox = idLabel ? `<div class="kot-no-box"><div class="kot-no-label">${idLabel}</div><div class="kot-no-num" style="font-size:${idPt}pt">${idNum}</div></div>` : ''
  const d = new Date(order.created_at)
  const dateStr = d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'})
  const timeStr = d.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',hour12:true})

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>KOT ${orderId}</title>
<style>
@page {
  size: 80mm auto;
  margin: 3mm 4mm;
}
* {
  box-sizing: border-box;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
body {
  font-family: 'Courier New', Courier, monospace;
  font-size: 11.5pt;
  font-weight: 900;
  width: 100%;
  margin: 0;
  padding: 0;
  color: #000000;
  background: #ffffff;
}
.app-name {
  font-size: 11pt;
  font-weight: 900;
  text-align: center;
  text-transform: uppercase;
  letter-spacing: 1px;
  margin-bottom: 1mm;
  color: #000000;
}
.event-name {
  font-size: 10pt;
  font-weight: 900;
  text-align: center;
  margin-bottom: 2mm;
  color: #000000;
  word-break: break-word;
}
.divider {
  border: none;
  border-top: 1.5px solid #000000;
  margin: 1.5mm 0;
}
.divider-dash {
  border: none;
  border-top: 1px dashed #000000;
  margin: 1.5mm 0;
}
.row {
  display: flex;
  justify-content: space-between;
  font-size: 9.5pt;
  font-weight: bold;
  margin: 0.8mm 0;
  color: #000000;
}
.row span:first-child {
  min-width: 14mm;
}
/* v2.23: the TABLE box is the only big box on the slip. The waiter number used to
   sit in an identical box at the bottom and runners delivered to the waiter's
   number; now the waiter is small text in the bottom corner. The table number
   is in a heavy sans-serif face (thick strokes print darker on thermal paper
   than Courier) and much bigger than before. */
.big-box {
  border: 4px solid #000000;
  text-align: center;
  padding: 1mm 1mm 1.5mm;
  margin: 2.5mm 0;
}
.big-label {
  font-size: 11pt;
  font-weight: 900;
  letter-spacing: 3px;
  color: #000000;
}
.big-num {
  font-family: 'Arial Black', 'Arial Bold', Arial, Helvetica, sans-serif;
  font-size: 56pt;
  font-weight: 900;
  line-height: 1;
  color: #000000;
  word-break: break-word;
}
/* A name rather than a number, so it has to survive being long */
.big-text {
  font-size: 21pt;
  font-weight: 900;
  line-height: 1.15;
  color: #000000;
  word-break: break-word;
}
.who-row {
  display: flex;
  gap: 1.5mm;
  margin: 1.5mm 0;
}
.who-box {
  flex: 1;
  border: 1.5px solid #000000;
  text-align: center;
  padding: 1.5mm 0.5mm;
  font-size: 9pt;
  font-weight: 900;
  color: #000000;
  word-break: break-word;
}
.who-label {
  font-size: 7.5pt;
  font-weight: bold;
  letter-spacing: 1px;
}
.waiter-box {
  border: 1.5px solid #000000;
  text-align: center;
  padding: 1.5mm;
  margin: 1.5mm 0;
  font-size: 10pt;
  font-weight: 900;
  color: #000000;
}
/* v2.23: dish and quantity a size up, in bold sans-serif, so the counter reads
   them at a glance */
.item-row {
  font-family: Arial, Helvetica, sans-serif;
  font-size: 16pt;
  font-weight: 700;
  line-height: 1.2;
  padding: 1.6mm 0;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  border-bottom: 1.2px dashed #000000;
  color: #000000;
  word-break: break-word;
}
.item-name {
  flex: 1;
  padding-right: 2mm;
}
/* v2.22: a dish's note (Jain, less spicy...) - big, bold, white on black across the slip,
   so nobody at the counter can miss it */
.item-note {
  flex-basis: 100%;
  margin: 1mm 0 0.5mm;
  background: #000000;
  color: #ffffff;
  font-size: 15pt;
  font-weight: 900;
  line-height: 1.2;
  padding: 1mm 1.5mm;
  word-break: break-word;
  text-transform: uppercase;
}
.item-qty {
  font-family: 'Arial Black', 'Arial Bold', Arial, Helvetica, sans-serif;
  font-size: 20pt;
  font-weight: 900;
  white-space: nowrap;
  color: #000000;
}
.item-tag {
  font-size: 8pt;
  font-weight: 900;
  background: #000000;
  color: #ffffff;
  padding: 0 1.5mm;
  margin-left: 1mm;
}
/* ss-total-59 */
.total-row {
  display: flex;
  justify-content: space-between;
  font-weight: 900;
  font-size: 13pt;
  margin-top: 1.5mm;
  padding-top: 1mm;
  border-top: 1.5px solid #000000;
  color: #000000;
}
/* The KOT number: runners and counters work by it, so it is the biggest thing on
   the slip, white on black at the top */
.kot-no-box {
  background: #000000;
  color: #ffffff;
  text-align: center;
  padding: 1.5mm 1mm 2mm;
  margin: 1mm 0 2mm;
}
.kot-no-label {
  font-size: 10pt;
  font-weight: 900;
  letter-spacing: 3px;
  color: #ffffff;
}
.kot-no-num {
  font-size: 40pt;
  font-weight: 900;
  line-height: 1.05;
  letter-spacing: 1px;
  color: #ffffff;
}
.kot-cat {
  font-size: 17pt;
  font-weight: 900;
  text-align: center;
  text-transform: uppercase;
  border: 2px solid #000000;
  padding: 1mm;
  margin: 1mm 0 2mm;
  word-break: break-word;
}
/* Last line: the app name, and the waiter small in the bottom-right corner */
.footer {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 9pt;
  font-weight: bold;
  color: #000000;
  margin-top: 2mm;
}
.footer-solo {
  justify-content: center;
}
.waiter-small {
  font-size: 8pt;
  font-weight: normal;
  white-space: nowrap;
  padding-left: 2mm;
}
</style>
</head>
<body>
<div class="app-name">Janu's Smart Serve</div>
<div class="event-name">${eventName}</div>
${idBox}
${order.kotTitle ? `<div class="kot-cat">${order.kotTitle}</div>` : ''}
<hr class="divider"/>
<div class="row"><span>Date:</span><span>${dateStr}</span></div>
<div class="row"><span>Time:</span><span>${timeStr}</span></div>
${isHelp ? `<div class="row"><span>Help:</span><span>${orderId}</span></div>` : ''}
<hr class="divider-dash"/>
<div class="big-box">
<div class="big-label">TABLE</div>
<div class="big-num" style="font-size:${tablePt}pt">${esc(tableNum)}</div>
</div>
${captainName ? `<div class="row"><span>Captain:</span><span>${captainName}</span></div>` : ''}
<hr class="divider"/>
${(order.order_items||[]).map(i => `
<div class="item-row">
<span class="item-name">${esc(i.menu_items?.name||'Item')}${i.menu_items?.is_live_counter ? '<span class=\"item-tag\">LIVE</span>' : ''}</span>
<span class="item-qty">x${i.quantity}</span>
${String(i.note || '').trim() ? '<div class="item-note">NOTE: ' + esc(String(i.note).trim()) + '</div>' : ''}
</div>`).join('')}
<hr class="divider"/>
<div class="total-row">
<span>Total Items</span>
<span>${(order.order_items||[]).reduce((s,i)=>s+i.quantity,0)}</span>
</div>
${waiterSmall
  ? `<div class="footer"><span>Janu's Smart Serve</span>${waiterSmall}</div>`
  : `<div class="footer footer-solo">-- Janu's Smart Serve --</div>`}
</body>
</html>`
}

export function printKotWindow(order, isHelp, eventName, opts = {}) {
  const html = kotSlipHtml(order, isHelp, eventName)
  // Epson TM-m30III — 58mm printable area, 4mm margins each side
  const w = opts.win || window.open('','_blank','width=400,height=600')
  // A blocked popup returns null, and the next line would throw with no
  // sign to the supervisor - the waiter gets assigned and nothing prints.
  if (!w) {
    if (!opts.quiet) alert('The print window was blocked by the browser.\n\n' +
      'Allow pop-ups for this site, then use Print KOT on the order card.\n\n' +
      'Look for the blocked pop-up icon at the right of the address bar.')
    return false
  }
  w.document.write(html)
  w.document.close()
  if (!opts.win) w.focus()
  // Print as soon as the slip is laid out (it has no pictures or web fonts, so
  // that is a few milliseconds), not after a fixed half second. 500 ms stays
  // as the latest it can be, as before. Closing straight after print() is safe:
  // with --kiosk-printing print() returns once the slip is sent to the printer.
  let printed = false
  const go = () => {
    if (printed) return
    printed = true
    try { w.print() } catch { /* window already closed */ }
    if (opts.win) { opts.done?.(); return }
    try { w.close() } catch { /* already closed */ }
  }
  try {
    if (w.document.readyState === 'complete') setTimeout(go, 30)
    else w.addEventListener('load', () => setTimeout(go, 30))
  } catch { /* fall back to the timer below */ }
  setTimeout(go, 500)
  return true
}

/* The same slip without a pop-up: from a hidden frame of this page, so nothing jumps in
   front of the desk. For the window of a second USB printer (pages/PrinterWindow).
   Resolves once the slip is sent to the printer. */
export function printKotHere(order, eventName) {
  return new Promise(resolve => {
    const f = document.createElement('iframe')
    f.setAttribute('aria-hidden', 'true')
    f.style.cssText = 'position:fixed;left:-1000px;top:0;width:400px;height:600px;border:0'
    document.body.appendChild(f)
    const done = () => { setTimeout(() => f.remove(), 1000); resolve(true) }
    try { printKotWindow(order, false, eventName, { quiet: true, win: f.contentWindow, done }) } catch { f.remove(); resolve(false) }
  })
}

/* A category KOT row (kots table) reshaped into what printKotWindow reads. */
export function kotAsOrder(k, label) {
  return {
    id: k.id, created_at: k.created_at, kotTitle: k.category_name || 'KOT', kotNo: k.kot_no,
    tables: { table_number: k.table_number }, captains: { name: k.captain_name || '' },
    waiters: { name: label || k.waiter_label || '' }, waiter_id: k.waiter_id,
    order_items: (Array.isArray(k.items) ? k.items : []).map(i => ({ quantity: i.qty || i.quantity || 1, note: i.note || '', menu_items: { name: i.name } })),
  }
}

/* A help request reshaped the same way, so both slips come off one code path
   and cannot drift apart. */
export function helpAsOrder(sos) {
  const lines = (sos.sos_request_items || []).length
    ? sos.sos_request_items
    : [{ item_name:'Help Request', quantity:1 }]
  return {
    id: sos.id,
    created_at: sos.created_at,
    tables: sos.tables,
    waiters: sos.waiters,
    captains: sos.captains,
    order_items: lines.map(li => ({
      quantity: li.quantity,
      menu_items: { name: li.item_name }
    }))
  }
}

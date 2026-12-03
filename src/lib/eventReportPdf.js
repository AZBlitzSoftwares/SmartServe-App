/* Draws the standard event report (eventReport.js) as a real PDF file and
   downloads it - no print dialog, so it also works in the laptop's desk
   window (which prints straight to the KOT printer) and with no internet.
   Loaded only when someone presses the button (the PDF library is large). */
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import logoUrl from '../assets/janus_logo.jpg'

const NAVY = [31, 42, 68]
const GOLD = [190, 150, 62]
const CREAM = [248, 244, 234]
const INK = [33, 33, 33]
const GREY = [112, 112, 112]
const LINE = [226, 221, 208]
const GREEN = [22, 140, 74]
const RED = [200, 50, 50]
const AMBER = [214, 128, 20]
const BLUE = [52, 98, 170]

const W = 210
const H = 297
const M = 14 // page margin

// The PDF's built-in font knows Western letters only: other characters would
// print as garbage, so they are spelled out or dropped.
const SAFE = /[^\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]/g
export function t(s) {
  return String(s ?? '')
    .replace(/[\u2192\u21D2]/g, '->').replace(/\u2190/g, '<-').replace(/\u20B9/g, 'Rs ').replace(/\u2264/g, '<=').replace(/\u2265/g, '>=')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(SAFE, '').replace(/\s+/g, ' ').trim()
}
const num = n => (n == null ? '-' : Number(n).toLocaleString('en-IN'))
const pct = x => (x == null ? '-' : `${Math.round(x * 100)}%`)
export const minutes = v => (v == null ? '-' : v < 10 ? `${(Math.round(v * 10) / 10).toFixed(1)} min` : `${Math.round(v)} min`)
const time = iso => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?([ap])\.?m\.?/i, ' $1m').toLowerCase() : '-')
const dateLong = d => {
  if (!d) return ''
  const x = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T12:00:00') : new Date(d)
  return x.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}
const hoursMins = m => (m == null ? '-' : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, '0')} min`)

async function imageData(url) {
  try {
    const blob = await (await fetch(url)).blob()
    return await new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result)
      r.onerror = reject
      r.readAsDataURL(blob)
    })
  } catch { return null }
}

// ------------------------------------------------------------------ drawing kit

function kit(doc) {
  const k = {
    fill: c => doc.setFillColor(...c),
    stroke: c => doc.setDrawColor(...c),
    color: c => doc.setTextColor(...c),
    font: (size, style = 'normal') => { doc.setFont('helvetica', style); doc.setFontSize(size) },
    text: (s, x, y, o = {}) => doc.text(t(s), x, y, o),
    width: s => doc.getTextWidth(t(s)),
    fit(s, maxW) {
      let x = t(s)
      if (doc.getTextWidth(x) <= maxW) return x
      while (x.length > 1 && doc.getTextWidth(x + '...') > maxW) x = x.slice(0, -1)
      return x + '...'
    },
  }
  return k
}

function sectionTitle(doc, k, y, title, sub) {
  k.font(14, 'bold'); k.color(NAVY); k.text(title, M, y)
  k.fill(GOLD); doc.rect(M, y + 2, 18, 0.8, 'F')
  if (sub) { k.font(8.5); k.color(GREY); k.text(sub, M, y + 7.5, { maxWidth: W - 2 * M }) }
  return y + (sub ? 12 : 8)
}

function tile(doc, k, x, y, w, h, value, label, color = NAVY, note) {
  k.fill(CREAM); k.stroke(LINE); doc.setLineWidth(0.2); doc.roundedRect(x, y, w, h, 2, 2, 'FD')
  k.font(value.length > 9 ? 12 : 16, 'bold'); k.color(color); k.text(value, x + w / 2, y + h * 0.48, { align: 'center' })
  k.font(7.2); k.color(GREY); k.text(label, x + w / 2, y + h * 0.48 + 5.2, { align: 'center', maxWidth: w - 3 })
  if (note) { k.font(6.5); k.color(GREY); k.text(note, x + w / 2, y + h - 2.2, { align: 'center', maxWidth: w - 3 }) }
}

function hbars(doc, k, x, y, w, rows, { color = NAVY, labelW = 42, rowH = 6.2, fmt = num, max } = {}) {
  const top = max ?? Math.max(1, ...rows.map(r => r.value || 0))
  rows.forEach((r, i) => {
    const yy = y + i * rowH
    k.font(7.8); k.color(INK); k.text(k.fit(r.label, labelW - 2), x, yy + rowH * 0.62)
    const bw = Math.max(0.4, ((r.value || 0) / top) * (w - labelW - 22))
    k.fill(r.color || color); doc.rect(x + labelW, yy + 1.1, bw, rowH - 2.2, 'F')
    k.font(7.8, 'bold'); k.color(INK); k.text(r.text ?? fmt(r.value), x + labelW + bw + 2, yy + rowH * 0.62)
  })
  return y + rows.length * rowH
}

// Vertical bars, stacked when a bar has several parts.
function vbars(doc, k, x, y, w, h, bars, { colors = [NAVY], labelEvery = 1, yTitle = '' } = {}) {
  const top = Math.max(1, ...bars.map(b => b.parts.reduce((s, v) => s + v, 0)))
  const nice = top <= 5 ? 5 : top <= 10 ? 10 : Math.ceil(top / 5) * 5
  const chartX = x + 8
  const chartW = w - 8
  k.stroke(LINE); doc.setLineWidth(0.15)
  for (let i = 0; i <= 4; i++) {
    const yy = y + h - (h * i) / 4
    doc.line(chartX, yy, chartX + chartW, yy)
    k.font(6.3); k.color(GREY); k.text(String(Math.round((nice * i) / 4)), chartX - 1.5, yy + 1, { align: 'right' })
  }
  if (yTitle) { k.font(6.5); k.color(GREY); k.text(yTitle, x, y - 2) }
  const slot = chartW / Math.max(1, bars.length)
  const bw = Math.max(0.6, slot * 0.72)
  bars.forEach((b, i) => {
    let base = y + h
    b.parts.forEach((v, p) => {
      if (!v) return
      const bh = (v / nice) * h
      k.fill(colors[p % colors.length]); doc.rect(chartX + i * slot + (slot - bw) / 2, base - bh, bw, bh, 'F')
      base -= bh
    })
    if (i % labelEvery === 0) {
      k.font(6); k.color(GREY)
      k.text(b.label, chartX + i * slot + slot / 2, y + h + 3.6, { align: 'center' })
    }
  })
}

// "KOTs through the evening": a filled step line.
function steps(doc, k, x, y, w, h, pts, { color = BLUE, labelEvery = 1 } = {}) {
  const top = Math.max(1, ...pts.map(p => p.n))
  const nice = top <= 5 ? 5 : top <= 10 ? 10 : Math.ceil(top / 5) * 5
  const chartX = x + 8
  const chartW = w - 8
  k.stroke(LINE); doc.setLineWidth(0.15)
  for (let i = 0; i <= 4; i++) {
    const yy = y + h - (h * i) / 4
    doc.line(chartX, yy, chartX + chartW, yy)
    k.font(6.3); k.color(GREY); k.text(String(Math.round((nice * i) / 4)), chartX - 1.5, yy + 1, { align: 'right' })
  }
  const slot = chartW / Math.max(1, pts.length)
  doc.setFillColor(205, 218, 240)
  pts.forEach((p, i) => {
    const bh = (p.n / nice) * h
    if (bh > 0) doc.rect(chartX + i * slot, y + h - bh, slot, bh, 'F')
  })
  k.stroke(color); doc.setLineWidth(0.6)
  let prevY = y + h
  pts.forEach((p, i) => {
    const yy = y + h - (p.n / nice) * h
    const xx = chartX + i * slot
    doc.line(xx, prevY, xx, yy)
    doc.line(xx, yy, xx + slot, yy)
    prevY = yy
    if (i % labelEvery === 0) { k.font(6); k.color(GREY); k.text(p.label, xx + slot / 2, y + h + 3.6, { align: 'center' }) }
  })
}

function legend(doc, k, x, y, items) {
  let xx = x
  for (const [c, label] of items) {
    k.fill(c); doc.rect(xx, y - 2.4, 3, 3, 'F')
    k.font(7); k.color(INK); k.text(label, xx + 4, y)
    xx += 6 + k.width(label) + 4
  }
}

function table(doc, y, head, body, opts = {}) {
  autoTable(doc, {
    startY: y,
    head: [head.map(t)],
    body: body.map(r => r.map(c => (typeof c === 'number' ? num(c) : t(c)))),
    theme: 'grid',
    margin: { left: M, right: M, top: 18, bottom: 16 },
    styles: { font: 'helvetica', fontSize: opts.fontSize || 7.6, cellPadding: 1.3, lineColor: LINE, lineWidth: 0.15, textColor: INK, overflow: 'linebreak' },
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: opts.fontSize || 7.6 },
    alternateRowStyles: { fillColor: [251, 249, 244] },
    columnStyles: opts.columnStyles || {},
    ...opts.extra,
  })
  return doc.lastAutoTable.finalY
}

const right = cols => Object.fromEntries(cols.map(c => [c, { halign: 'right' }]))

// ------------------------------------------------------------------ the report

export async function buildEventReportPdf(R, { source = 'cloud' } = {}) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
  const k = kit(doc)
  const ev = R.event
  const h = R.headline
  const logo = await imageData(logoUrl)
  const evName = t(ev.name || 'Event')
  const modeLabel = R.isCaptain ? 'Captain service' : 'Guest self-service'

  // ---------------- page 1: cover + at a glance
  k.fill(NAVY); doc.rect(0, 0, W, 78, 'F')
  k.fill(GOLD); doc.rect(0, 78, W, 1.2, 'F')
  if (logo) { try { doc.addImage(logo, 'JPEG', M, 12, 34, 34) } catch { /* no logo */ } }
  const tx = logo ? M + 40 : M
  k.font(9, 'bold'); k.color(GOLD); k.text("JANU'S SMART SERVE · EVENT SERVICE REPORT", tx, 18)
  k.font(20, 'bold'); doc.setTextColor(255, 255, 255)
  const nameLines = doc.splitTextToSize(evName, W - tx - M)
  doc.text(nameLines.slice(0, 2), tx, 28)
  let cy = 28 + Math.min(2, nameLines.length) * 8
  k.font(9.5); doc.setTextColor(235, 230, 215)
  const facts = [ev.venue, dateLong(ev.date), ev.catering_company ? `Catering: ${ev.catering_company}` : '', modeLabel].filter(Boolean)
  doc.text(doc.splitTextToSize(t(facts.join('   ·   ')), W - tx - M), tx, cy)
  k.font(8); doc.setTextColor(200, 195, 180)
  k.text(`Service: first order ${time(h.first)} · last order ${time(h.last)} · last delivery ${time(h.lastDelivery)} · ${hoursMins(h.serviceMinutes)}`, tx, 66)
  k.text(`Data: ${source === 'laptop' ? 'the event laptop (offline server)' : 'the cloud'} · report made ${new Date(R.generatedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })}`, tx, 71)

  let y = 88
  y = sectionTitle(doc, k, y, 'At a glance', h.excluded ? `${h.excluded} order(s) placed outside the chosen time (set-up / practice) are left out of every figure.` : '')
  const tw = (W - 2 * M - 4 * 3) / 5
  const row = (yy, list) => list.forEach(([v, l, c, n], i) => tile(doc, k, M + i * (tw + 3), yy, tw, 19, v, l, c, n))
  row(y, [[num(h.received), 'Orders received', NAVY], [num(h.accepted), 'Accepted by a waiter', BLUE, pct(h.received ? h.accepted / h.received : null)],
    [num(h.delivered), 'Delivered', GREEN, pct(h.received ? h.delivered / h.received : null)], [num(h.cancelled), 'Cancelled', RED, pct(h.received ? h.cancelled / h.received : null)],
    [num(h.open), 'Still open at the end', AMBER]])
  y += 22
  row(y, [[num(h.platesOrdered), 'Plates ordered', NAVY], [num(h.platesServed), 'Plates served', GREEN], [num(h.platesCancelled), 'Plates cancelled', RED],
    [num(h.dishes), 'Different dishes', NAVY, `${h.categories} categories · ${h.courses} courses`], [num(h.kots), 'KOTs', NAVY, `${num(h.kotsDelivered)} delivered`]])
  y += 22
  row(y, [[minutes(h.wait.median), 'Typical wait (median)', NAVY, 'order placed -> at the table'], [minutes(h.wait.average), 'Average wait', NAVY],
    [pct(h.wait.within5), 'Delivered within 5 min', GREEN], [pct(h.wait.within10), 'Delivered within 10 min', GREEN],
    [minutes(h.pickup.median), 'Pick-up to table', NAVY, 'waiter given it -> delivered']])
  y += 22
  row(y, [[time(h.first), 'First order', NAVY], [time(h.last), 'Last order', NAVY], [time(h.lastDelivery), 'Last delivery', NAVY],
    [num(h.tables), 'Tables served', NAVY], [R.isCaptain ? `${h.captains} / ${h.runners}` : num(h.runners), R.isCaptain ? 'Captains / runners' : 'Runners', NAVY]])
  y += 27

  // order flow + delivery bands side by side
  const half = (W - 2 * M - 8) / 2
  k.font(10, 'bold'); k.color(NAVY); k.text('Order flow', M, y)
  k.text('How quickly orders reached the table', M + half + 8, y)
  hbars(doc, k, M, y + 3, half, [
    { label: 'Received', value: h.received, color: NAVY },
    { label: 'Accepted by a waiter', value: h.accepted, color: BLUE },
    { label: 'Delivered', value: h.delivered, color: GREEN },
    { label: 'Cancelled', value: h.cancelled, color: RED },
    { label: 'Still open', value: h.open, color: AMBER },
  ], { labelW: 36, rowH: 7.4 })
  const delivN = h.wait.n || 1
  hbars(doc, k, M + half + 8, y + 3, half, R.bands.map((b, i) => ({
    label: b.label, value: b.n, text: `${num(b.n)}  (${pct(b.share)})`, color: [GREEN, [90, 160, 90], AMBER, [220, 110, 40], RED, [150, 30, 30]][i],
  })), { labelW: 24, rowH: 6.2, max: delivN })
  y += 3 + 6 * 7.4 + 4
  k.font(7.5); k.color(GREY)
  k.text(`Orders waited ${minutes(h.toAccept.median)} (typical) for a waiter to be given the order. Wait = from the order being placed on the tablet to "Delivered" at the desk.`, M, y, { maxWidth: W - 2 * M })

  // ---------------- page 2: through the evening
  doc.addPage()
  y = sectionTitle(doc, k, 22, 'How the evening unfolded', 'Orders every 15 minutes (by what became of them) and KOTs every 10 minutes.')
  const o15 = R.orders15
  const every15 = Math.max(1, Math.ceil(o15.length / 14))
  vbars(doc, k, M, y + 4, W - 2 * M, 55, o15.map(s => ({ label: time(s.at).replace(/ ([ap]m)$/, '$1'), parts: [s.parts.delivered || 0, s.parts.cancelled || 0, s.parts.open || 0] })),
    { colors: [GREEN, RED, AMBER], labelEvery: every15, yTitle: 'Orders' })
  legend(doc, k, M + 8, y + 66, [[GREEN, 'Delivered'], [RED, 'Cancelled'], [AMBER, 'Still open']])
  if (R.busiest15) { k.font(7.5); k.color(GREY); k.text(`Busiest 15 minutes: ${time(R.busiest15.at)} with ${R.busiest15.n} orders.`, W - M, y + 66, { align: 'right' }) }
  y += 76
  k.font(10, 'bold'); k.color(NAVY); k.text('KOTs through the evening (per 10 minutes)', M, y)
  const k10 = R.kots10
  steps(doc, k, M, y + 5, W - 2 * M, 45, k10.map(s => ({ label: time(s.at).replace(/ ([ap]m)$/, '$1'), n: s.n })), { labelEvery: Math.max(1, Math.ceil(k10.length / 14)) })
  if (R.busiest10) { k.font(7.5); k.color(GREY); k.text(`Busiest 10 minutes: ${time(R.busiest10.at)} with ${R.busiest10.n} KOTs. ${num(h.kots)} KOTs in all.`, W - M, y + 56, { align: 'right' }) }
  y += 62
  k.font(10, 'bold'); k.color(NAVY); k.text('Hour by hour', M, y)
  table(doc, y + 2, ['Hour', 'Orders', 'Plates', 'Delivered', 'Cancelled', 'Typical wait'],
    R.hours.map(x => [`${time(x.at)} - ${time(new Date(Date.parse(x.at) + 3600000).toISOString())}`, x.orders, x.plates, x.delivered, x.cancelled, minutes(x.medianWait)]),
    { columnStyles: right([1, 2, 3, 4, 5]) })

  // ---------------- page 3: delivery times
  doc.addPage()
  y = sectionTitle(doc, k, 22, 'Delivery times', `${num(h.wait.n)} delivered orders. Wait = order placed on the tablet -> marked Delivered.`)
  vbars(doc, k, M, y + 4, W - 2 * M - 52, 52, R.histogram.map(b => ({ label: b.label, parts: [b.n] })), { colors: [NAVY], labelEvery: 2, yTitle: 'Orders' })
  k.font(6.5); k.color(GREY); k.text('minutes from order to table', M + (W - 2 * M - 52) / 2, y + 63, { align: 'center' })
  const sx = W - M - 46
  ;[[minutes(h.wait.median), 'Typical (median)'], [minutes(h.wait.average), 'Average'], [pct(h.wait.within5), 'Within 5 min'], [pct(h.wait.within10), 'Within 10 min'], [minutes(h.wait.longest), 'Longest']]
    .forEach(([v, l], i) => tile(doc, k, sx, y + 2 + i * 12.4, 46, 11, v, l))
  y += 70
  const colW = (W - 2 * M - 6) / 2
  k.font(10, 'bold'); k.color(NAVY); k.text('Top 10 quickest orders', M, y); k.text('Top 10 longest waits', M + colW + 6, y)
  const qRows = R.quickest.map(o => [time(o.placedAt), o.table ?? '-', o.plates, minutes(o.wait)])
  const lRows = R.longest.map(o => [time(o.placedAt), o.table ?? '-', o.plates, minutes(o.wait)])
  const head = ['Placed', 'Table', 'Plates', 'Wait']
  const yQ = table(doc, y + 2, head, qRows, { extra: { margin: { left: M, right: M + colW + 6 }, tableWidth: colW }, columnStyles: right([1, 2, 3]) })
  const yL = table(doc, y + 2, head, lRows, { extra: { margin: { left: M + colW + 6, right: M }, tableWidth: colW }, columnStyles: right([1, 2, 3]) })
  y = Math.max(yQ, yL) + 8
  if (y < H - 60 && R.captains.length) {
    k.font(10, 'bold'); k.color(NAVY); k.text('Waiting for a waiter, and the walk to the table', M, y)
    k.font(8); k.color(INK)
    k.text(`Order placed -> waiter given it: typical ${minutes(h.toAccept.median)}, average ${minutes(h.toAccept.average)}.   Waiter given it -> delivered: typical ${minutes(h.pickup.median)}, average ${minutes(h.pickup.average)}.`, M, y + 6, { maxWidth: W - 2 * M })
  } else if (y < H - 40) {
    k.font(8); k.color(INK)
    k.text(`Order placed -> waiter given it: typical ${minutes(h.toAccept.median)}, average ${minutes(h.toAccept.average)}.   Waiter given it -> delivered: typical ${minutes(h.pickup.median)}, average ${minutes(h.pickup.average)}.`, M, y, { maxWidth: W - 2 * M })
  }

  // ---------------- page 4: courses and categories
  doc.addPage()
  y = sectionTitle(doc, k, 22, 'Courses (counters)', 'Plates per course, and how quickly the dishes of each course reached the table.')
  const top = R.courses.slice(0, 18)
  y = hbars(doc, k, M, y + 1, W - 2 * M, top.map(c => ({ label: c.name, value: c.served, text: `${num(c.served)} served`, color: NAVY })), { labelW: 50, rowH: 5.6 }) + 4
  y = table(doc, y, ['Course', 'Orders', 'KOTs', 'Ordered', 'Served', 'Cancelled', 'Typical wait', 'Within 5 min'],
    R.courses.map(c => [c.name, c.orders, c.kots, c.ordered, c.served, c.cancelled, minutes(c.median), pct(c.within5)]),
    { columnStyles: { 0: { cellWidth: 48 }, ...right([1, 2, 3, 4, 5, 6, 7]) } }) + 8
  if (y > H - 50) { doc.addPage(); y = 22 }
  y = sectionTitle(doc, k, y, 'Categories', 'Every category that received orders.')
  table(doc, y, ['Category', 'Course', 'Orders', 'Ordered', 'Served', 'Cancelled', 'Typical wait', 'Within 5 min'],
    R.categories.map(c => [c.name, c.course, c.orders, c.ordered, c.served, c.cancelled, minutes(c.median), pct(c.within5)]),
    { columnStyles: { 0: { cellWidth: 44 }, 1: { cellWidth: 36 }, ...right([2, 3, 4, 5, 6, 7]) } })

  // ---------------- every dish (dish-wise delay)
  doc.addPage()
  y = sectionTitle(doc, k, 22, 'Every dish', 'Plates ordered, served and cancelled for each dish, and the wait for that dish (order placed -> its KOT delivered).')
  table(doc, y, ['#', 'Dish', 'Category', 'Orders', 'Ordered', 'Served', 'Cancelled', 'Typical', 'Average', 'Longest', '<= 5 min'],
    R.dishes.map((d, i) => [i + 1, d.name + (d.live ? ' (live)' : ''), d.category, d.orders, d.ordered, d.served, d.cancelled, minutes(d.median), minutes(d.average), minutes(d.longest), pct(d.within5)]),
    { fontSize: 7, columnStyles: { 0: { cellWidth: 7, halign: 'right' }, 1: { cellWidth: 46 }, 2: { cellWidth: 30 }, ...right([3, 4, 5, 6, 7, 8, 9, 10]) } })

  // ---------------- tables, captains, runners
  doc.addPage()
  y = sectionTitle(doc, k, 22, 'Tables', 'Orders and plates per table.')
  y = table(doc, y, ['Table', 'Orders', 'Delivered', 'Cancelled', 'Still open', 'Plates', 'Served', 'Typical wait', 'Within 5 min'],
    R.tables.map(x => [`Table ${x.name}`, x.orders, x.delivered, x.cancelled, x.open, x.plates, x.served, minutes(x.median), pct(x.within5)]),
    { columnStyles: right([1, 2, 3, 4, 5, 6, 7, 8]) }) + 8
  if (R.captains.length) {
    if (y > H - 50) { doc.addPage(); y = 22 }
    y = sectionTitle(doc, k, y, 'Captains', 'Orders taken by each captain login.')
    y = table(doc, y, ['Captain', 'Orders', 'Delivered', 'Cancelled', 'Still open', 'Plates', 'Typical wait'],
      R.captains.map(x => [x.name, x.orders, x.delivered, x.cancelled, x.open, x.plates, minutes(x.median)]),
      { columnStyles: right([1, 2, 3, 4, 5, 6]) }) + 8
  }
  if (R.runners.length) {
    if (y > H - 50) { doc.addPage(); y = 22 }
    y = sectionTitle(doc, k, y, 'Runners (waiters)', 'KOTs each runner was given and delivered.')
    table(doc, y, ['Runner', 'Given', 'Delivered', 'Cancelled', 'Plates delivered', 'Pick-up to table', 'Order to table'],
      R.runners.map(x => [x.name, x.given, x.delivered, x.cancelled, x.plates, minutes(x.pickup), minutes(x.wait)]),
      { columnStyles: right([1, 2, 3, 4, 5, 6]) })
  }

  // ---------------- cancellations, help, feedback
  doc.addPage()
  y = sectionTitle(doc, k, 22, 'Cancellations', `${num(R.cancellations.orders)} whole order(s) cancelled, ${num(h.platesCancelled)} plate(s) cancelled in all.`)
  if (!h.platesCancelled) y += 6
  const who = Object.entries(R.cancellations.byWho).sort((a, b) => b[1] - a[1])
  if (who.length) y = hbars(doc, k, M, y, W - 2 * M, who.map(([l, n]) => ({ label: l, value: n, text: `${num(n)} plates`, color: RED })), { labelW: 62, rowH: 6 }) + 4
  const reasons = Object.entries(R.cancellations.reasons).sort((a, b) => b[1] - a[1]).slice(0, 8)
  if (reasons.length) y = table(doc, y, ['Reason given for cancelled orders', 'Orders'], reasons, { columnStyles: right([1]) }) + 4
  if (R.cancellations.dishes.length) {
    y = table(doc, y, ['Most cancelled dishes', 'Category', 'Plates cancelled', 'Plates ordered'],
      R.cancellations.dishes.map(d => [d.name, d.category, d.cancelled, d.ordered]), { columnStyles: right([2, 3]) }) + 8
  }
  if (y > H - 60) { doc.addPage(); y = 22 }
  y = sectionTitle(doc, k, y, 'Help requests', R.help.total ? `${num(R.help.total)} request(s) from the tables, ${num(R.help.resolved)} marked done. Typical time to done: ${minutes(R.help.toResolve.median)}.` : 'No help requests.')
  if (!R.help.total) y += 6
  const types = Object.entries(R.help.types).sort((a, b) => b[1] - a[1])
  if (types.length) y = hbars(doc, k, M, y, W - 2 * M, types.map(([l, n]) => ({ label: l, value: n, color: BLUE })), { labelW: 50, rowH: 6 }) + 4
  const asked = Object.entries(R.help.items).sort((a, b) => b[1] - a[1]).slice(0, 12)
  if (asked.length) y = table(doc, y, ['Asked for', 'Quantity'], asked, { columnStyles: right([1]) }) + 8
  if (y > H - 60) { doc.addPage(); y = 22 }
  const f = R.feedback
  y = sectionTitle(doc, k, y, 'Guest feedback', f.total ? `${num(f.total)} guest(s) left feedback.` : 'No feedback was given on the tablets.')
  if (f.total) {
    const fw = (W - 2 * M - 4 * 3) / 5
    ;[[f.rating, 'Overall'], [f.food, 'Food'], [f.service, 'Service'], [f.presentation, 'Presentation'], [f.app, 'Tablet ordering']]
      .forEach(([v, l], i) => tile(doc, k, M + i * (fw + 3), y, fw, 17, v == null ? '-' : `${v.toFixed(1)} / 5`, l, GOLD))
    y += 21
    y = hbars(doc, k, M, y, (W - 2 * M) / 2, f.stars.map(s => ({ label: `${s.s} star${s.s > 1 ? 's' : ''}`, value: s.n, color: GOLD })), { labelW: 16, rowH: 5.6 }) + 4
    if (f.comments.length) {
      table(doc, y, ['Table', 'Guest', 'Rating', 'Comment'], f.comments.map(c => [c.table, c.name, c.rating ?? '', c.comment]),
        { columnStyles: { 0: { cellWidth: 14 }, 1: { cellWidth: 30 }, 2: { cellWidth: 14 } } })
    }
  }

  // ---------------- how it is counted
  doc.addPage()
  y = sectionTitle(doc, k, 22, 'How the numbers are counted')
  const notes = [
    ['Orders received', 'Every order placed on a guest or captain tablet.'],
    ['Accepted by a waiter', 'A waiter or runner was given the order (or one of its KOTs) at the desk, or it was delivered.'],
    ['Delivered / Cancelled / Still open', 'The order\'s final status. "Still open" orders were never marked delivered or cancelled before the report was made.'],
    ['Plates', 'Dish quantities. Ordered = served + cancelled + still open. A dish cancelled on its own counts as cancelled; the rest of its order still counts.'],
    ['KOTs', 'Kitchen order tickets (one per course or category of an order). Cancel slips are not counted.'],
    ['Wait (order to table)', 'From the order being placed on the tablet to its KOT (or the order) being marked Delivered.'],
    ['Pick-up to table', 'From a waiter being given the order or KOT to it being marked Delivered.'],
    ['Typical', 'The median: half the orders were quicker, half slower. Less affected by a few very long waits than the average.'],
    ['Dish wait', 'The wait of the KOT that carried the dish.'],
  ]
  y = table(doc, y, ['Figure', 'What it means'], notes, { columnStyles: { 0: { cellWidth: 46, fontStyle: 'bold' } } }) + 8
  k.font(10, 'bold'); k.color(NAVY); k.text('Data check', M, y)
  k.font(8.2); k.color(INK)
  const check = [
    `Source: ${source === 'laptop' ? 'the event laptop (offline server). After "Upload to Cloud" the same report from the cloud shows the same numbers.' : 'the cloud.'}`,
    `${num(h.received)} orders = ${num(h.delivered)} delivered + ${num(h.cancelled)} cancelled + ${num(h.open)} still open.`,
    `${num(h.platesOrdered)} plates ordered = ${num(h.platesServed)} served + ${num(h.platesCancelled)} cancelled + ${num(h.platesOpen)} still open, on ${num(h.dishLines)} dish lines.`,
    `${num(h.kots)} KOTs: ${num(h.kotsDelivered)} delivered, ${num(h.kotsCancelled)} cancelled, ${num(h.kots - h.kotsDelivered - h.kotsCancelled)} other.`,
    R.opts?.from || R.opts?.to ? `Time window: orders placed ${R.opts.from ? 'from ' + time(R.opts.from) : ''} ${R.opts.to ? 'to ' + time(R.opts.to) : ''}; ${num(h.excluded)} order(s) outside it are left out.` : 'Every order of the event is included.',
  ]
  check.forEach((line, i) => k.text(line, M, y + 6 + i * 5.2, { maxWidth: W - 2 * M }))

  // ---------------- header and footer on every page
  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    if (p > 1) {
      k.fill(NAVY); doc.rect(0, 0, W, 11, 'F')
      k.font(8, 'bold'); doc.setTextColor(255, 255, 255); doc.text(k.fit(evName, 120), M, 7)
      k.font(7.5); doc.setTextColor(220, 210, 180); doc.text(t([dateLong(ev.date), ev.venue].filter(Boolean).join(' · ')), W - M, 7, { align: 'right' })
    }
    k.stroke(LINE); doc.setLineWidth(0.2); doc.line(M, H - 10, W - M, H - 10)
    k.font(7); k.color(GREY)
    doc.text("Janu's Smart Serve · Event Service Report", M, H - 6)
    doc.text(`Page ${p} of ${pages}`, W - M, H - 6, { align: 'right' })
  }
  return doc
}

export function reportFileName(ev) {
  const d = ev?.date ? String(ev.date).slice(0, 10) : new Date().toISOString().slice(0, 10)
  // plain letters only: some browsers drop a file name with other characters
  const name = t(ev?.name || 'Event').replace(/[^A-Za-z0-9 &()_,.'+-]+/g, '-').replace(/\s*-\s*(-\s*)+/g, ' - ').replace(/\s+/g, ' ').trim()
  return `${name.slice(0, 80)} - Event Report - ${d}.pdf`
}

// A link with the file name, like the CSV export: works in every browser
// window, including the laptop's desk window, and offline.
export async function downloadEventReport(R, opts) {
  const doc = await buildEventReportPdf(R, opts)
  const url = URL.createObjectURL(doc.output('blob'))
  const a = document.createElement('a')
  a.href = url
  a.download = reportFileName(R.event)
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
  return doc
}

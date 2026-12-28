/* The dish lines of an order when some of them were cancelled
   (Guest Self-Service and Captain Service; db/2026-12-01_item_cancel.sql).

   A dish line keeps what is still coming in quantity and what was cancelled
   in cancelled_qty, so everything that adds up quantity (the desk, slips,
   reports) counts only what is still coming. A line cancelled in full stays
   with quantity 0 and is shown struck through.

   Since v2.30 the tablets cancel only whole orders. Single lines are still
   cancelled by the desk's "Cancel this KOT", and orders of earlier events
   have them. */

// Still coming. (A line without a quantity has always meant one.)
export const liveQty = oi => (oi?.quantity == null ? 1 : Math.max(0, Number(oi.quantity) || 0))
// Cancelled from this line
export const cutQty = oi => Math.max(0, Number(oi?.cancelled_qty) || 0)
// What was ordered
export const orderedQty = oi => liveQty(oi) + cutQty(oi)

const nameOf = oi => oi?.menu_items?.name || oi?.name || 'Item'

/* The lines of an order for a card or a slip.
   live: [{ ...line, quantity }]  still coming (quantity > 0)
   cut:  [{ ...line, quantity }]  cancelled dishes (quantity = how many were cancelled)
   An order that was cancelled as a whole shows what was ordered as live (its
   card already says Cancelled), so nothing looks struck through twice. */
export function splitLines(items, orderStatus) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean)
  if (orderStatus === 'cancelled') {
    return { live: list.map(oi => ({ ...oi, quantity: orderedQty(oi) })).filter(oi => oi.quantity > 0), cut: [] }
  }
  return {
    live: list.filter(oi => liveQty(oi) > 0).map(oi => ({ ...oi, quantity: liveQty(oi) })),
    cut: list.filter(oi => cutQty(oi) > 0).map(oi => ({ ...oi, quantity: cutQty(oi) })),
  }
}

// Only what is still coming (slips, counts, reorder)
export const liveLines = items => splitLines(items).live
export const liveCount = items => liveLines(items).reduce((n, oi) => n + oi.quantity, 0)

// Same dish order everywhere (the database gives no order for one order's dishes)
export const byDish = (a, b) => String(nameOf(a)).localeCompare(String(nameOf(b)))

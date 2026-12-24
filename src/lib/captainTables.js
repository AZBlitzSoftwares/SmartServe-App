/* v2.29: which tables a captain looks after (Captain Service events).

   captains.own_tables holds a list of table numbers, e.g. [71,72,73,74,75].
   Empty (null) = no tables of their own: that captain sees every table, as
   before. It only decides what the tablet SHOWS first - any table can still
   be opened by its number, and Track answers for every table.

   Multi-kitchen and Maestro events keep their own link (captains.table_number). */

// The captain's tables that exist at this event, in order. total 0 = not known.
export function ownTables(captain, total = 0) {
  const raw = Array.isArray(captain?.own_tables) ? captain.own_tables : []
  return [...new Set(raw.map(Number))]
    .filter(n => Number.isInteger(n) && n > 0 && (!total || n <= total))
    .sort((a, b) => a - b)
}

// [1,2,3,7] -> "1–3, 7"
export function tablesText(list) {
  const out = []
  for (let i = 0; i < list.length; i++) {
    let j = i
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++
    out.push(j === i ? String(list[i]) : list[i] + (j === i + 1 ? ', ' : '–') + list[j])
    i = j
  }
  return out.join(', ')
}

/* What the admin types: "1-3", "1 to 3", "1, 2, 3", "1 2 3", "61-63, 70", "T4 - T6".
   Returns { list } or { error }; an empty box is an empty list. */
export function parseTables(text, total = 0) {
  const s = String(text ?? '').toLowerCase()
    .replace(/tables?/g, ' ').replace(/\bt(?=\s*\d)/g, ' ')
    .replace(/\b(and)\b|[&+;/]/g, ',')
    .replace(/\s*(?:–|—|-|to|till)\s*/g, '-')
    .trim()
  if (!s) return { list: [] }
  const set = new Set()
  for (const part of s.split(/[\s,]+/).filter(Boolean)) {
    const m = part.match(/^(\d{1,4})(?:-(\d{1,4}))?$/)
    if (!m) return { error: 'Type table numbers like 1-3 or 1, 2, 3.' }
    let a = Number(m[1]), b = m[2] ? Number(m[2]) : a
    if (a > b) [a, b] = [b, a]
    if (a < 1 || (total && b > total)) return { error: total ? 'This event has tables 1 to ' + total + '.' : 'Table numbers start at 1.' }
    for (let n = a; n <= b; n++) set.add(n)
  }
  return { list: [...set].sort((x, y) => x - y) }
}

// Captain 1 gets the first `per` tables, Captain 2 the next ones … in the order given.
export function shareOut(captains, total, per) {
  return captains.map((c, i) => {
    const from = i * per + 1
    const to = Math.min(total, from + per - 1)
    return { captain: c, tables: from > total ? [] : Array.from({ length: to - from + 1 }, (_, k) => from + k) }
  })
}

/* Who covers what: used = tables are given out at this event; none = tables no
   captain has; shared = tables of two or more captains; free = captains without
   tables of their own (they see every table). */
export function coverage(captains, total) {
  const by = new Map()
  const free = []
  for (const c of captains) {
    const own = ownTables(c, total)
    if (!own.length) free.push(c)
    for (const n of own) by.set(n, [...(by.get(n) || []), c.name])
  }
  const none = []
  for (let n = 1; n <= total; n++) if (!by.has(n)) none.push(n)
  return { used: by.size > 0, none, free,
    shared: [...by].filter(([, names]) => names.length > 1).sort((a, b) => a[0] - b[0]).map(([table, names]) => ({ table, names })) }
}

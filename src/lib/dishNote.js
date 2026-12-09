/* A note on a dish (v2.22): "Less spicy", "Jain", "no tomato".

   Guest tablets and captain tablets (ordinary events; Maestro and
   multi-kitchen keep their own). The note rides on the cart line, goes to
   the database with the order (order_items.note, ss_place_order) and is
   printed on every KOT that carries the dish, in big bold letters on black.

   One note per dish line: "2 x Paneer Tikka" with "Less spicy" means both
   plates. A guest who wants one plate different writes it: "1 less spicy". */

// One tap each, no keyboard. The same words as the Maestro captain, plus Less salt.
export const DISH_NOTES = ['Jain', 'No onion-garlic', 'Less spicy', 'Extra spicy', 'Less oil', 'Less salt', 'No ajinomoto']
// The "Soft Drink" item: which drink
export const DRINK_NOTES = ['Coke', 'Diet Coke', 'Sprite', 'Thums Up', 'Fanta', 'Limca', 'Soda']
export const notesFor = name => (/\bsoft\s*drinks?\b/i.test(String(name || '')) ? DRINK_NOTES : DISH_NOTES)

// What fits on a KOT without taking over the slip
export const NOTE_MAX = 80

// "Less spicy, No cheese" <-> ['Less spicy', 'No cheese']
export const splitNote = s => String(s || '').split(/[,|]/).map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean)
export const joinNote = parts => {
  const seen = new Set()
  const out = []
  for (const p of parts) {
    const t = String(p || '').replace(/\s+/g, ' ').trim()
    const k = t.toLowerCase()
    if (t && !seen.has(k)) { seen.add(k); out.push(t) }
  }
  return out.join(', ')
}

/* The note as it will be saved: the chips in their fixed order, then the
   typed words. Cut to NOTE_MAX so a long paragraph cannot fill the slip. */
export function buildNote(chips, picked, typed) {
  const on = new Set([...picked].map(x => String(x).toLowerCase()))
  const fixed = chips.filter(c => on.has(c.toLowerCase()))
  return joinNote([...fixed, ...splitNote(typed)]).slice(0, NOTE_MAX).trim()
}

/* A saved note back into chips + typed words, for editing */
export function readNote(note, chips) {
  const byLow = new Map(chips.map(c => [c.toLowerCase(), c]))
  const picked = new Set()
  const typed = []
  for (const p of splitNote(note)) {
    const c = byLow.get(p.toLowerCase())
    if (c) picked.add(c); else typed.push(p)
  }
  return { picked, typed: typed.join(', ') }
}

/* Letters the kitchen printer cannot print (it prints English letters only):
   Gujarati, Hindi, Arabic, Chinese, emoji... Accents (é) are fine. */
export const hasForeignLetters = s => /[^ -\u024F\u1E00-\u1EFF\u2000-\u206F\u20B9]/u.test(String(s || '').replace(/\s/g, ' '))

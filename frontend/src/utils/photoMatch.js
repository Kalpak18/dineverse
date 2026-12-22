// Which dish does "Classic Margherita.jpg" belong to? Matches photo file names
// to menu items. For each item, the closest name wins:
//   1. the full name                     "Classic Margherita (8 inch)"
//   2. the name without its (…) part     → both sizes share one photo
//   3. also without a leading Veg/Chicken → "Schezwan Momos" serves both
const clean = (s) => String(s)
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/&/g, ' and ').replace(/['’`]/g, '')
  .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

const noBrackets = (s) => String(s).replace(/\([^)]*\)/g, ' ');
const noDiet = (s) => clean(s).replace(/^(non veg|veg|chicken) /, '');

// "Latte.jpg", "Latte (1).jpg" and "Latte copy.jpg" are all "Latte"
export function photoName(fileName) {
  return clean(String(fileName).replace(/\.[a-z0-9]+$/i, '').replace(/(\s*\(\d{1,2}\)| copy( \d+)?)$/i, ''));
}

const itemNames = (name) => [...new Set([clean(name), clean(noBrackets(name)), noDiet(noBrackets(name))])].filter(Boolean);

// files: [{ name }] → { matches: Map(file → [items]), unmatched: [files] }
export function matchPhotos(files, items) {
  const byName = new Map();
  for (const f of files) {
    const n = photoName(f.name);
    if (n && !byName.has(n)) byName.set(n, f);
  }
  const matches = new Map();
  for (const item of items) {
    const hit = itemNames(item.name).find((n) => byName.has(n));
    if (!hit) continue;
    const f = byName.get(hit);
    matches.set(f, [...(matches.get(f) || []), item]);
  }
  return { matches, unmatched: files.filter((f) => !matches.has(f)) };
}

// Raw-material units. Stock and recipes are kept in g / ml / pcs;
// people buy and price in kg / litre / piece.
export const UNITS = [
  { value: 'g', label: 'Weight (kg / g)' },
  { value: 'ml', label: 'Liquid (litre / ml)' },
  { value: 'pcs', label: 'Pieces' },
];
export const BIG = { g: { name: 'kg', f: 1000 }, ml: { name: 'litre', f: 1000 }, pcs: { name: 'pc', f: 1 } };
// Entry choices for a material: big unit first
export const ENTRY = {
  g: [{ name: 'kg', f: 1000 }, { name: 'g', f: 1 }],
  ml: [{ name: 'litre', f: 1000 }, { name: 'ml', f: 1 }],
  pcs: [{ name: 'pcs', f: 1 }],
};

const trim = (n, dp) => String(Math.round(n * 10 ** dp) / 10 ** dp);
export function fmtQty(qty, unit) {
  const n = Number(qty) || 0;
  if (unit === 'pcs') return `${trim(n, 2)} pcs`;
  if (Math.abs(n) >= 1000) return `${trim(n / 1000, 2)} ${unit === 'g' ? 'kg' : 'l'}`;
  return `${trim(n, 1)} ${unit}`;
}
// ₹ cost of qty (in g / ml / pcs) at unitCost per kg / litre / piece
export const costOf = (qty, unit, unitCost) => (Number(qty) / BIG[unit].f) * Number(unitCost || 0);

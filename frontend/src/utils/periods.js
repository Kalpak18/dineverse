// Report periods in India dates (YYYY-MM-DD), both days included.
export const ymd = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export function periodRange(key) {
  const today = ymd(new Date());
  const [y, m] = today.split('-').map(Number);
  const first = (yy, mm) => `${yy}-${String(mm).padStart(2, '0')}-01`;
  const last = (yy, mm) => ymd(new Date(Date.UTC(yy, mm, 0, 12)));
  if (key === 'last') {
    const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
    return { from: first(py, pm), to: last(py, pm) };
  }
  if (key === 'quarter') {
    // Indian quarters: Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar
    const qStart = [1, 4, 7, 10].filter((s) => s <= m).pop();
    return { from: first(y, qStart), to: today };
  }
  if (key === 'week') {
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 6);
    return { from: d.toISOString().slice(0, 10), to: today };
  }
  return { from: first(y, m), to: today };
}

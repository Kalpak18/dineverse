// Same label the customer app builds when a table is picked by hand
// ("5" → "Table 5"; area prefix unless it's the default area).
function canonicalTableLabel(label, areaName) {
  const t = String(label || '').trim();
  const normalized = /^\d+$/.test(t) ? `Table ${t}` : /^t\d+$/i.test(t) ? `Table ${t.slice(1)}` : t;
  if (areaName && areaName !== 'General' && !normalized.startsWith(areaName)) return `${areaName} — ${normalized}`;
  return normalized;
}

module.exports = { canonicalTableLabel };

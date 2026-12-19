const { ok, fail } = require('../utils/respond');
const asyncHandler = require('../utils/asyncHandler');
const { localDate } = require('../utils/localDate');
const { gstReport, invoiceCsv, tallyXml } = require('../services/gstReport');

// ?from=YYYY-MM-DD&to=YYYY-MM-DD (India dates, both included). Default: this month so far.
function range(q) {
  const today = localDate();
  const from = q.from || `${today.slice(0, 8)}01`;
  const to = q.to || today;
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(from) || !re.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
    return { error: 'Dates must look like 2026-12-01' };
  }
  if (from > to) return { error: '"From" date is after "To" date' };
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 366) return { error: 'Pick a range of one year or less' };
  return { from, to };
}

// GET /api/reports/gst
exports.getGstReport = asyncHandler(async (req, res) => {
  const r = range(req.query);
  if (r.error) return fail(res, r.error, 400);
  const report = await gstReport(req.cafeId, r.from, r.to);
  const { invoices, ...rest } = report;
  ok(res, { report: { ...rest, invoice_count: invoices.length } });
});

// GET /api/reports/gst/invoices.csv
exports.exportGstCsv = asyncHandler(async (req, res) => {
  const r = range(req.query);
  if (r.error) return fail(res, r.error, 400);
  const report = await gstReport(req.cafeId, r.from, r.to);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="gst-invoices-${r.from}-to-${r.to}.csv"`);
  res.send(invoiceCsv(report));
});

// POST /api/reports/gst/tally  { from, to, company?, ledgers?, create_ledgers? }
exports.exportTally = asyncHandler(async (req, res) => {
  const r = range(req.body || {});
  if (r.error) return fail(res, r.error, 400);
  const report = await gstReport(req.cafeId, r.from, r.to);
  const body = req.body || {};
  const company = typeof body.company === 'string' ? body.company.trim().slice(0, 100) : '';
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="tally-sales-${r.from}-to-${r.to}.xml"`);
  res.send(tallyXml(report, { company, ledgers: body.ledgers, createLedgers: body.create_ledgers === true }));
});

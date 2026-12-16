// Printable table cards (A4, 4 per page): café logo + name, "Scan to order",
// the table's own QR (with its secret token, so orders land on this table),
// the table name big, and a short web address for phones that can't scan.
// Print → "Save as PDF" gives the PDF to send to a print shop.
import { printNow } from './printWindow';
import { qrSvg } from './upiPay';
import { customerHostLabel } from './appOrigins';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function tableCardsHtml({ cafe, tables, urlFor }) {
  const short = `${customerHostLabel()}/cafe/${cafe?.slug || ''}`;
  const cards = tables.map((t) => `
    <section class="card">
      ${cafe?.logo_url ? `<img class="logo" src="${esc(cafe.logo_url)}" alt="" />` : ''}
      <p class="name">${esc(cafe?.name || '')}</p>
      <p class="cta">Scan to see the menu &amp; order</p>
      <div class="qr">${qrSvg(urlFor(t), { size: 220, margin: 1, label: `QR code for ${t.label}` })}</div>
      <p class="table">${esc(/^\d+$/.test(String(t.label)) ? `Table ${t.label}` : t.label)}</p>
      <p class="short">No camera? Open <b>${esc(short)}</b></p>
      <p class="pay">Order from your phone · Pay at the counter or by UPI</p>
    </section>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"/><title>Table cards</title><style>
  @page { size: A4; margin: 8mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: #111; }
  .sheet { display: grid; grid-template-columns: 1fr 1fr; gap: 6mm; }
  .card { height: 136mm; border: 1.5px dashed #999; border-radius: 6mm; padding: 7mm 6mm; text-align: center;
          display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2.5mm; break-inside: avoid; page-break-inside: avoid; }
  .logo { max-height: 16mm; max-width: 50mm; object-fit: contain; }
  .name { font-size: 18pt; font-weight: 800; line-height: 1.1; }
  .cta { font-size: 11pt; font-weight: 600; color: #333; }
  .qr svg { width: 58mm; height: 58mm; display: block; }
  .table { font-size: 22pt; font-weight: 900; letter-spacing: 0.5px; }
  .short { font-size: 9pt; color: #333; word-break: break-all; }
  .pay { font-size: 8pt; color: #666; }
</style></head><body><div class="sheet">${cards}</div></body></html>`;
}

export function printTableCards(args) {
  printNow(tableCardsHtml(args));
}

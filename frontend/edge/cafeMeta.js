// Cloudflare Pages version of middleware.js (Vercel): link previews for
// WhatsApp / Google / Twitter. Bots don't run JavaScript, so for them we
// splice the café's name, photo and JSON-LD into the HTML shell. Humans get
// the normal app untouched.

const BOT_UA = /bot|crawler|spider|facebookexternalhit|whatsapp|twitterbot|linkedinbot|slackbot|discordbot|telegrambot|applebot|bingbot|googlebot|duckduckbot|yandex|baidu/i;

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export async function cafeMeta(context, slug) {
  const { request, env, next } = context;
  if (!slug || !BOT_UA.test(request.headers.get('user-agent') || '')) return next();

  const backend = env.BACKEND_URL || 'https://api.dine-verse.com';
  let cafe = null;
  try {
    const res = await fetch(`${backend}/api/cafes/${encodeURIComponent(slug)}`, { cf: { cacheTtl: 300 } });
    if (res.ok) cafe = (await res.json()).cafe || null;
  } catch { /* fall through to the plain app */ }
  if (!cafe) return next();

  const title = `${cafe.name}${cafe.city ? ` in ${cafe.city}` : ''} | Order Online | DineVerse`;
  const desc = `Order food online from ${cafe.name}${cafe.city ? ` in ${cafe.city}` : ''}. Browse the menu and order in real-time.`;
  const image = cafe.cover_image_url || 'https://www.dine-verse.com/preview.png';
  const url = `https://www.dine-verse.com/cafe/${encodeURIComponent(slug)}`;

  const ld = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Restaurant',
    name: cafe.name,
    url,
    ...(cafe.address && { address: { '@type': 'PostalAddress', streetAddress: cafe.address, addressLocality: cafe.city || '' } }),
    ...(cafe.cover_image_url && { image: cafe.cover_image_url }),
    ...(cafe.description && { description: cafe.description }),
    servesCuisine: 'Various',
    hasMenu: url,
  }).replace(/</g, '\\u003c');

  const shellRes = await env.ASSETS.fetch(new URL('/', request.url));
  if (!shellRes.ok) return next();
  const shell = await shellRes.text();

  const meta = `
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(desc)}" />
    <meta property="og:title" content="${esc(cafe.name)} — Order Online | DineVerse" />
    <meta property="og:description" content="${esc(desc)}" />
    <meta property="og:image" content="${esc(image)}" />
    <meta property="og:url" content="${esc(url)}" />
    <meta property="og:type" content="restaurant" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(cafe.name)} — Order Online | DineVerse" />
    <meta name="twitter:image" content="${esc(image)}" />
    <script type="application/ld+json">${ld}</script>`;

  return new Response(shell.replace(/<title>[^<]*<\/title>/, () => meta), {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

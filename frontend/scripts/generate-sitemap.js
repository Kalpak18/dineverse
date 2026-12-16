/**
 * generate-sitemap.js
 *
 * Runs before `vite build` to produce a fully static sitemap.xml.
 * Fetches all active café slugs from the backend with a 60-second timeout
 * (generous, so a slow API never drops café pages). Falls back to static pages only
 * if the API is unreachable, so the build never fails.
 *
 * Usage: node scripts/generate-sitemap.js
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const BASE_URL  = 'https://www.dine-verse.com';
const BUSINESS  = 'https://business.dine-verse.com';
const RIDER     = 'https://rider.dine-verse.com';
// A relative VITE_API_URL ("/api") only works in the browser
const API_BASE  = /^https?:/.test(process.env.VITE_API_URL || '') ? process.env.VITE_API_URL : 'https://api.dine-verse.com/api';

const STATIC_PAGES = [
  { loc: `${BASE_URL}/`,        changefreq: 'weekly',  priority: 1.0 },
  { loc: `${BASE_URL}/explore`, changefreq: 'daily',   priority: 0.9 },
  { loc: `${BASE_URL}/map`,     changefreq: 'daily',   priority: 0.8 },
  { loc: `${BASE_URL}/scan`,    changefreq: 'monthly', priority: 0.6 },
  { loc: `${BASE_URL}/contact`, changefreq: 'monthly', priority: 0.5 },
  { loc: `${BASE_URL}/terms`,   changefreq: 'monthly', priority: 0.4 },
  { loc: `${BASE_URL}/privacy`, changefreq: 'monthly', priority: 0.4 },
  { loc: `${BASE_URL}/refund`,  changefreq: 'monthly', priority: 0.3 },
];

// business. and rider. each get their own sitemap (served by vercel.json per address)
const BUSINESS_PAGES = [
  { loc: `${BUSINESS}/`,               changefreq: 'weekly',  priority: 1.0 },
  { loc: `${BUSINESS}/owner/register`, changefreq: 'monthly', priority: 0.8 },
  { loc: `${BUSINESS}/owner/login`,    changefreq: 'monthly', priority: 0.5 },
];
const RIDER_PAGES = [
  { loc: `${RIDER}/`,               changefreq: 'weekly',  priority: 1.0 },
  { loc: `${RIDER}/rider/register`, changefreq: 'monthly', priority: 0.8 },
  { loc: `${RIDER}/rider/login`,    changefreq: 'monthly', priority: 0.5 },
];

async function fetchCafeSlugs() {
  const url = `${API_BASE}/cafes/sitemap-slugs`;
  try {
    console.log('[sitemap] Fetching café slugs from', url);
    const res = await fetch(url, {
      signal: AbortSignal.timeout(60_000), // 60s: long enough for Render cold start
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    const { slugs } = await res.json();
    console.log(`[sitemap] Got ${slugs.length} café(s)`);
    return slugs;
  } catch (err) {
    console.warn(`[sitemap] Could not fetch café slugs (${err.message}) — building static-only sitemap`);
    return [];
  }
}

function urlEntry({ loc, lastmod, changefreq, priority }) {
  return [
    '  <url>',
    `    <loc>${loc}</loc>`,
    lastmod ? `    <lastmod>${lastmod}</lastmod>` : null,
    `    <changefreq>${changefreq}</changefreq>`,
    `    <priority>${priority.toFixed(1)}</priority>`,
    '  </url>',
  ].filter(Boolean).join('\n');
}

async function main() {
  const cafeSlugs = await fetchCafeSlugs();

  const cafeEntries = cafeSlugs.map(({ slug, updated_at }) => ({
    loc:        `${BASE_URL}/cafe/${slug}`,
    lastmod:    updated_at ? new Date(updated_at).toISOString().slice(0, 10) : undefined,
    changefreq: 'weekly',
    priority:   0.7,
  }));

  const write = (name, entries) => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      '',
      entries.map(urlEntry).join('\n\n'),
      '',
      '</urlset>',
    ].join('\n');
    const outPath = resolve(__dirname, `../public/seo/${name}`);
    writeFileSync(outPath, xml, 'utf8');
    console.log(`[sitemap] Wrote ${entries.length} URL(s) to ${outPath}`);
  };
  mkdirSync(resolve(__dirname, '../public/seo'), { recursive: true });
  write('sitemap-www.xml', [...STATIC_PAGES, ...cafeEntries]);
  write('sitemap-business.xml', BUSINESS_PAGES);
  write('sitemap-rider.xml', RIDER_PAGES);
}

main().catch((err) => {
  console.error('[sitemap] Fatal:', err);
  process.exit(1);
});

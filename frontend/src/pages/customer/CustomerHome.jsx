// DineVerse home (www.dine-verse.com/): the page customers find on Google.
// Café owners and riders have their own homes on business. and rider.
import { Link, Navigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import {
  QrCode, MapPin, ShoppingBag, Motorbike, UtensilsCrossed, BellRing, ReceiptIndianRupee as Receipt, CalendarCheck,
  Gift, Smartphone, Wallet, ChevronRight, Store, ChevronDown,
} from 'lucide-react';
import DineLogo from '../../components/DineLogo';
import SiteFooter from '../../components/SiteFooter';
import { appUrl } from '../../utils/appOrigins';
import { getCustomer } from '../../utils/customerAccount';

const SEO_TITLE = 'DineVerse | Scan, Order & Track Food at Cafés Near You';
const SEO_DESC  = 'Scan the QR on your table, order from your phone and track it live. '
  + 'Dine-in, takeaway and delivery from cafés and restaurants near you. No app download needed.';
const SEO_URL   = 'https://www.dine-verse.com/';

const STEPS = [
  { icon: QrCode,          title: 'Scan',          text: 'Scan the QR code on your table, or pick a café near you.' },
  { icon: UtensilsCrossed, title: 'Order',         text: 'See the full menu with photos and prices, and order in a few taps.' },
  { icon: BellRing,        title: 'Track',         text: 'Watch your order go from kitchen to table, live.' },
  { icon: Wallet,          title: 'Pay at counter', text: 'Pay the café the usual way. No card details in the app.' },
];

const FEATURES = [
  { icon: Smartphone,    title: 'No app download needed', text: 'Works in your phone browser straight from the table QR.' },
  { icon: ShoppingBag,   title: 'Dine-in, takeaway, delivery', text: 'Order at the table, pick up on the way, or get it delivered.' },
  { icon: Receipt,       title: 'Call waiter, ask for the bill', text: 'One tap from your phone, no waving needed.' },
  { icon: CalendarCheck, title: 'Book a table', text: 'Reserve ahead at cafés that take bookings.' },
  { icon: Gift,          title: 'First-visit discount and rewards', text: 'Free DineVerse account: a discount on your first visit and rewards as you keep coming back.' },
  { icon: MapPin,        title: 'Cafés near you', text: 'Find places around you on a list or a map.' },
];

const FAQ = [
  ['Do I need to download an app?', 'No. Scan the QR code on your table and the menu opens in your phone browser. You can also install DineVerse on your home screen for quicker access.'],
  ['How do I pay?', 'You pay the café directly at the counter, by cash or UPI, just like always.'],
  ['Can I track my order?', 'Yes. After ordering you see live updates as the kitchen accepts, cooks and serves your order.'],
  ['Is there an offer for new customers?', 'Yes. With a free DineVerse account you get a discount on your first visit to a café, then more rewards as you keep coming back.'],
  ['Which cafés are on DineVerse?', 'Open "Find cafés near you" to see DineVerse cafés and restaurants around you.'],
];

export default function CustomerHome() {
  // Signed-in customers come to order, not to read about DineVerse:
  // straight to the cafés near them (the installed apps already start there)
  if (getCustomer()) return <Navigate to="/explore" replace />;
  return (
    <div className="min-h-screen bg-white font-sans">
      <Helmet>
        <title>{SEO_TITLE}</title>
        <meta name="description" content={SEO_DESC} />
        <link rel="canonical" href={SEO_URL} />
        <meta property="og:url" content={SEO_URL} />
        <meta property="og:title" content={SEO_TITLE} />
        <meta property="og:description" content={SEO_DESC} />
        <meta name="twitter:title" content={SEO_TITLE} />
        <meta name="twitter:description" content={SEO_DESC} />
        <script type="application/ld+json">{JSON.stringify([
          {
            '@context': 'https://schema.org',
            '@type': 'WebSite',
            name: 'DineVerse',
            url: SEO_URL,
          },
          {
            '@context': 'https://schema.org',
            '@type': 'Organization',
            name: 'DineVerse',
            url: SEO_URL,
            logo: 'https://www.dine-verse.com/icons/icon-512x512.png',
            email: 'hello@dine-verse.com',
          },
          {
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: FAQ.map(([q, a]) => ({
              '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a },
            })),
          },
        ])}</script>
      </Helmet>

      {/* Nav */}
      <nav className="sticky top-0 z-50 bg-white/90 backdrop-blur border-b border-gray-100 px-4 sm:px-6 py-3">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
          <DineLogo size="sm" />
          <div className="flex items-center gap-2 sm:gap-4 text-sm">
            <Link to="/explore" className="hidden sm:inline text-gray-600 hover:text-brand-600 font-medium">Find cafés</Link>
            <a href={appUrl('business', '/')} className="hidden sm:inline text-gray-600 hover:text-brand-600 font-medium">For cafés</a>
            <Link to="/account" className="px-3 py-2 rounded-lg border border-gray-200 text-gray-800 font-medium hover:bg-gray-50">
              Sign in
            </Link>
          </div>
        </div>
      </nav>

      {/* Hero */}
      <section className="bg-gradient-to-br from-brand-50 via-orange-50 to-white">
        <div className="max-w-6xl mx-auto px-5 sm:px-6 pt-12 pb-14 md:py-24 text-center md:text-left md:flex md:items-center md:gap-12">
          <div className="flex-1">
            <h1 className="text-4xl md:text-6xl font-extrabold text-gray-900 leading-tight">
              Order from your table.<br />
              <span className="text-brand-500">No waiting.</span>
            </h1>
            <p className="mt-5 text-lg text-gray-600 max-w-lg mx-auto md:mx-0">
              Scan the QR on your table, order from your phone and track it live.
              Pay at the counter like always.
            </p>
            <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center md:justify-start">
              <Link
                to="/scan"
                className="inline-flex items-center justify-center gap-2 px-7 py-4 bg-brand-500 hover:bg-brand-600 text-white font-bold rounded-xl shadow-lg shadow-brand-200 transition-colors"
              >
                <QrCode className="w-5 h-5" /> Scan QR to order
              </Link>
              <Link
                to="/explore"
                className="inline-flex items-center justify-center gap-2 px-7 py-4 bg-white hover:bg-gray-50 text-gray-900 font-bold rounded-xl border border-gray-200 shadow-sm transition-colors"
              >
                <MapPin className="w-5 h-5 text-brand-500" /> Find cafés near you
              </Link>
            </div>
            <div className="mt-6 inline-flex items-center gap-2 text-sm text-green-800 bg-green-50 border border-green-200 rounded-xl px-4 py-2.5">
              <Gift className="w-4 h-4 flex-shrink-0" />
              <span>Free account: a discount on your first visit and rewards as you keep coming back</span>
            </div>
          </div>

          {/* Order tracking preview */}
          <div className="hidden md:flex flex-1 justify-end" aria-hidden="true">
            <div className="w-72 bg-white rounded-3xl shadow-2xl shadow-orange-100 border border-gray-100 p-5">
              <p className="text-xs text-gray-400">Token</p>
              <p className="text-4xl font-black text-gray-900">#12</p>
              <div className="mt-4 space-y-2">
                {[['Order placed', true], ['Accepted', true], ['Cooking', true], ['Ready', false], ['Served', false]].map(([label, done]) => (
                  <div key={label} className="flex items-center gap-3">
                    <span className={`w-5 h-5 rounded-full flex items-center justify-center ${done ? 'bg-green-500' : 'bg-gray-200'}`}>
                      {done && <span className="w-2 h-2 rounded-full bg-white" />}
                    </span>
                    <span className={`text-sm ${done ? 'text-gray-900 font-medium' : 'text-gray-400'}`}>{label}</span>
                  </div>
                ))}
              </div>
              <div className="mt-5 grid grid-cols-2 gap-2 text-xs font-semibold">
                <span className="text-center border border-brand-300 text-brand-600 rounded-lg py-2">Call waiter</span>
                <span className="text-center border border-brand-300 text-brand-600 rounded-lg py-2">Request bill</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="py-16 px-5 sm:px-6">
        <div className="max-w-6xl mx-auto">
          <h2 className="text-2xl md:text-3xl font-extrabold text-gray-900 text-center">How it works</h2>
          <div className="mt-10 grid grid-cols-2 md:grid-cols-4 gap-4 md:gap-6">
            {STEPS.map(({ icon: Icon, title, text }, i) => (
              <div key={title} className="bg-gray-50 rounded-2xl p-5 text-center">
                <div className="w-12 h-12 mx-auto rounded-xl bg-brand-500 text-white flex items-center justify-center">
                  <Icon className="w-6 h-6" />
                </div>
                <p className="mt-3 text-xs font-semibold text-brand-600">Step {i + 1}</p>
                <h3 className="font-bold text-gray-900">{title}</h3>
                <p className="mt-1 text-sm text-gray-500">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features */}
      <section className="py-16 px-5 sm:px-6 bg-gray-50">
        <div className="max-w-6xl mx-auto">
          <h2 className="text-2xl md:text-3xl font-extrabold text-gray-900 text-center">Eating out, made easy</h2>
          <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <div key={title} className="bg-white rounded-2xl p-5 border border-gray-100 flex gap-4">
                <div className="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center flex-shrink-0">
                  <Icon className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-gray-900">{title}</h3>
                  <p className="mt-1 text-sm text-gray-500">{text}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* The other two apps */}
      <section className="py-16 px-5 sm:px-6">
        <div className="max-w-6xl mx-auto grid md:grid-cols-2 gap-4">
          <a href={appUrl('business', '/')} className="group rounded-2xl p-6 bg-gray-900 text-white flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-white/10 flex items-center justify-center flex-shrink-0"><Store className="w-6 h-6" /></div>
            <div className="flex-1">
              <h3 className="font-bold text-lg">Own a café or restaurant?</h3>
              <p className="text-sm text-gray-300">QR ordering, kitchen screen and GST billing with DineVerse Business. Free for 3 months.</p>
            </div>
            <ChevronRight className="w-5 h-5 text-gray-400 group-hover:translate-x-1 transition-transform" />
          </a>
          <a href={appUrl('rider', '/')} className="group rounded-2xl p-6 bg-brand-500 text-white flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-white/15 flex items-center justify-center flex-shrink-0"><Motorbike className="w-6 h-6" /></div>
            <div className="flex-1">
              <h3 className="font-bold text-lg">Deliver with DineVerse</h3>
              <p className="text-sm text-white/85">Pick up and deliver orders near you. Earn on your own schedule.</p>
            </div>
            <ChevronRight className="w-5 h-5 text-white/70 group-hover:translate-x-1 transition-transform" />
          </a>
        </div>
      </section>

      {/* FAQ */}
      <section className="pb-16 px-5 sm:px-6">
        <div className="max-w-3xl mx-auto">
          <h2 className="text-2xl md:text-3xl font-extrabold text-gray-900 text-center">Questions</h2>
          <div className="mt-8 divide-y divide-gray-100 border border-gray-100 rounded-2xl">
            {FAQ.map(([q, a]) => (
              <details key={q} className="group px-5 py-4">
                <summary className="flex items-center justify-between cursor-pointer list-none font-semibold text-gray-900">
                  {q}
                  <ChevronDown className="w-4 h-4 text-gray-400 group-open:rotate-180 transition-transform" />
                </summary>
                <p className="mt-2 text-sm text-gray-600">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}

// DineVerse Rider home (rider.dine-verse.com/): the page delivery partners
// find on Google. Signed-in riders skip it and go straight to their jobs.
import { Link, Navigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { Clock, IndianRupee, Navigation, Mail, UserPlus, MapPin, Package, CheckCircle2, Bike } from 'lucide-react';
import SiteFooter from '../../components/SiteFooter';

const SEO_TITLE = 'DineVerse Rider | Become a Food Delivery Partner';
const SEO_DESC  = 'Deliver food from cafés and restaurants near you with DineVerse Rider. '
  + 'Work when you want, see every rupee you earn, one-tap navigation. Join in minutes.';
const SEO_URL   = 'https://rider.dine-verse.com/';

const PERKS = [
  { icon: Clock,       title: 'Work when you want', text: 'No fixed shifts. Take jobs when it suits you.' },
  { icon: IndianRupee, title: 'See every rupee', text: 'Your earnings for each delivery, day and week in one place.' },
  { icon: Navigation,  title: 'One-tap navigation', text: 'Open the route to the café and the customer in Maps.' },
  { icon: Mail,        title: 'No password to remember', text: 'Log in with a 6-digit code sent to your email.' },
];

const STEPS = [
  { icon: UserPlus,     title: 'Sign up',  text: 'Your name, email, phone and the area you deliver in.' },
  { icon: Package,      title: 'Get jobs', text: 'Orders near your base location show up in the app.' },
  { icon: MapPin,       title: 'Pick up',  text: 'Collect the order at the café counter.' },
  { icon: CheckCircle2, title: 'Deliver',  text: 'Hand it over, mark it delivered, see it in your earnings.' },
];

export default function RiderHome() {
  if (localStorage.getItem('dineverse_rider_token')) return <Navigate to="/rider/jobs" replace />;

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
      </Helmet>

      <nav className="sticky top-0 z-50 bg-white/90 backdrop-blur border-b border-gray-100 px-4 sm:px-6 py-3">
        <div className="max-w-6xl mx-auto flex items-center justify-between">
          <span className="flex items-center gap-2 font-extrabold text-gray-900">
            <span className="w-8 h-8 rounded-lg bg-brand-500 text-white flex items-center justify-center"><Bike className="w-5 h-5" /></span>
            DineVerse Rider
          </span>
          <Link to="/rider/login" className="px-3 py-2 rounded-lg border border-gray-200 text-sm text-gray-800 font-medium hover:bg-gray-50">
            Log in
          </Link>
        </div>
      </nav>

      <section className="bg-gradient-to-br from-orange-50 via-white to-white">
        <div className="max-w-3xl mx-auto px-5 sm:px-6 pt-12 pb-14 md:py-24 text-center">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-brand-500 text-white flex items-center justify-center shadow-lg shadow-brand-200">
            <Bike className="w-8 h-8" />
          </div>
          <h1 className="mt-6 text-4xl md:text-6xl font-extrabold text-gray-900 leading-tight">
            Deliver food.<br /><span className="text-brand-500">Earn on your schedule.</span>
          </h1>
          <p className="mt-5 text-lg text-gray-600 max-w-xl mx-auto">
            Pick up orders from cafés and restaurants near you and deliver them to customers.
          </p>
          <div className="mt-8 flex flex-col sm:flex-row gap-3 justify-center">
            <Link to="/rider/register" className="px-8 py-4 bg-brand-500 hover:bg-brand-600 text-white font-bold rounded-xl shadow-lg shadow-brand-200 transition-colors">
              Join as a rider
            </Link>
            <Link to="/rider/login" className="px-8 py-4 bg-white hover:bg-gray-50 text-gray-900 font-bold rounded-xl border border-gray-200 transition-colors">
              I already have an account
            </Link>
          </div>
        </div>
      </section>

      <section className="py-16 px-5 sm:px-6 bg-gray-50">
        <div className="max-w-6xl mx-auto">
          <h2 className="text-2xl md:text-3xl font-extrabold text-gray-900 text-center">Why ride with DineVerse</h2>
          <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {PERKS.map(({ icon: Icon, title, text }) => (
              <div key={title} className="bg-white rounded-2xl p-5 border border-gray-100">
                <div className="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center"><Icon className="w-5 h-5" /></div>
                <h3 className="mt-3 font-bold text-gray-900">{title}</h3>
                <p className="mt-1 text-sm text-gray-500">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="py-16 px-5 sm:px-6">
        <div className="max-w-6xl mx-auto">
          <h2 className="text-2xl md:text-3xl font-extrabold text-gray-900 text-center">How it works</h2>
          <div className="mt-10 grid grid-cols-2 md:grid-cols-4 gap-4">
            {STEPS.map(({ icon: Icon, title, text }, i) => (
              <div key={title} className="text-center p-4">
                <div className="w-12 h-12 mx-auto rounded-full bg-gray-900 text-white flex items-center justify-center"><Icon className="w-5 h-5" /></div>
                <p className="mt-3 text-xs font-semibold text-brand-600">Step {i + 1}</p>
                <h3 className="font-bold text-gray-900">{title}</h3>
                <p className="mt-1 text-sm text-gray-500">{text}</p>
              </div>
            ))}
          </div>
          <div className="mt-10 text-center">
            <Link to="/rider/register" className="inline-block px-8 py-4 bg-brand-500 hover:bg-brand-600 text-white font-bold rounded-xl transition-colors">
              Join as a rider
            </Link>
          </div>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}

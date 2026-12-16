// One footer for the three home pages (www / business. / rider.): every app
// links to the others, so people (and Google) can find all three.
import { Link } from 'react-router-dom';
import DineLogo from './DineLogo';
import { appUrl, appForHost } from '../utils/appOrigins';

// A link inside this app stays a router Link; a link to another app is a plain <a>
function AppLink({ app, to, children }) {
  const here = appForHost(window.location.hostname);
  const cls = 'hover:text-white transition-colors';
  return app === here
    ? <Link to={to} className={cls}>{children}</Link>
    : <a href={appUrl(app, to)} className={cls}>{children}</a>;
}

export default function SiteFooter() {
  return (
    <footer className="bg-gray-900 text-gray-400 py-12 px-6">
      <div className="max-w-6xl mx-auto">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-8 mb-8">
          <div className="col-span-2 sm:col-span-1">
            <div className="mb-3"><DineLogo size="sm" white /></div>
            <p className="text-xs leading-relaxed">
              Scan, order and track at cafés and restaurants across India. Made in India.
            </p>
          </div>
          <div>
            <p className="font-semibold text-white text-sm mb-3">For customers</p>
            <ul className="space-y-2 text-sm">
              <li><AppLink app="customer" to="/explore">Find cafés near you</AppLink></li>
              <li><AppLink app="customer" to="/scan">Scan &amp; order</AppLink></li>
              <li><AppLink app="customer" to="/map">Cafés on the map</AppLink></li>
              <li><AppLink app="customer" to="/account">My account</AppLink></li>
            </ul>
          </div>
          <div>
            <p className="font-semibold text-white text-sm mb-3">For cafés</p>
            <ul className="space-y-2 text-sm">
              <li><AppLink app="business" to="/">DineVerse Business</AppLink></li>
              <li><AppLink app="business" to="/owner/register">Start free trial</AppLink></li>
              <li><AppLink app="business" to="/owner/login">Owner &amp; staff login</AppLink></li>
            </ul>
          </div>
          <div>
            <p className="font-semibold text-white text-sm mb-3">For riders</p>
            <ul className="space-y-2 text-sm">
              <li><AppLink app="rider" to="/">Deliver with DineVerse</AppLink></li>
              <li><AppLink app="rider" to="/rider/register">Join as a rider</AppLink></li>
              <li><AppLink app="rider" to="/rider/login">Rider login</AppLink></li>
            </ul>
          </div>
        </div>
        <div className="border-t border-gray-800 pt-6 flex flex-col sm:flex-row justify-between items-center gap-3">
          <p className="text-xs">© {new Date().getFullYear()} DineVerse. All rights reserved.</p>
          <div className="flex flex-wrap justify-center items-center gap-4 text-xs">
            <Link to="/terms"   className="hover:text-white transition-colors">Terms</Link>
            <Link to="/privacy" className="hover:text-white transition-colors">Privacy</Link>
            <Link to="/refund"  className="hover:text-white transition-colors">Refund Policy</Link>
            <Link to="/contact" className="hover:text-white transition-colors">Contact</Link>
            <a href="mailto:hello@dine-verse.com" className="hover:text-white transition-colors">hello@dine-verse.com</a>
          </div>
        </div>
      </div>
    </footer>
  );
}

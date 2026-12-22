import { useEffect, useRef, useState } from 'react';
import { TriangleAlert, CircleHelp } from 'lucide-react';

let open = null; // set while <ConfirmHost /> is on screen

/**
 * "Are you sure?" in DineVerse's own design. Resolves true or false.
 *   if (!(await askConfirm({ title: 'Log out?', action: 'Log out' }))) return;
 * `danger` (default) makes the action button red.
 */
export function askConfirm({ title, body = '', action = 'Yes', cancel = 'Cancel', danger = true }) {
  if (!open) return Promise.resolve(false); // never go ahead without asking
  return new Promise((resolve) => open({ title, body, action, cancel, danger, resolve }));
}

export const askLogout = (body = 'You will need your email and password to log in again.') =>
  askConfirm({ title: 'Log out?', body, action: 'Log out' });

export function ConfirmHost() {
  const [q, setQ] = useState(null);
  const cancelRef = useRef(null);
  const boxRef = useRef(null);

  useEffect(() => {
    open = (next) => setQ((prev) => { prev?.resolve(false); return next; });
    return () => { open = null; };
  }, []);

  useEffect(() => {
    if (!q) return undefined;
    const before = document.activeElement;
    cancelRef.current?.focus(); // Enter never confirms by accident
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); q.resolve(false); setQ(null); }
      if (e.key === 'Tab') { // stay inside the question
        const [first, last] = boxRef.current.querySelectorAll('button');
        e.preventDefault();
        (document.activeElement === first ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); before?.focus?.(); };
  }, [q]);

  if (!q) return null;
  const answer = (yes) => { q.resolve(yes); setQ(null); };
  const Icon = q.danger ? TriangleAlert : CircleHelp;

  return (
    <div className="fixed inset-0 z-[10000] bg-black/50 flex items-end sm:items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) answer(false); }}>
      <div ref={boxRef} role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body"
        className="w-full max-w-sm max-h-full overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <span className={`w-11 h-11 rounded-xl flex items-center justify-center ${q.danger ? 'bg-red-50 text-red-600' : 'bg-brand-50 text-brand-600'}`}>
          <Icon className="w-6 h-6" aria-hidden="true" />
        </span>
        <h2 id="confirm-title" className="mt-3 text-lg font-bold text-gray-900 break-words">{q.title}</h2>
        <p id="confirm-body" className="mt-1 text-sm text-gray-600 whitespace-pre-line break-words">{q.body}</p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button ref={cancelRef} type="button" onClick={() => answer(false)}
            className="min-h-[48px] rounded-xl border border-gray-200 text-gray-700 font-semibold hover:bg-gray-50">{q.cancel}</button>
          <button type="button" onClick={() => answer(true)}
            className={`min-h-[48px] px-2 rounded-xl text-white font-semibold ${q.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-brand-500 hover:bg-brand-600'}`}>{q.action}</button>
        </div>
      </div>
    </div>
  );
}

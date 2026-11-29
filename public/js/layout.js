// The header that every page shares: links depend on who is logged in.
// This only decides what to SHOW. The server checks the role on every request.
import { logout } from './api.js';
import { getSession } from './session.js';
import { clear, el } from './ui.js';

export function renderHeader(current) {
  const header = document.getElementById('site-header');
  if (!header) return;
  const session = getSession();
  const link = (href, text, id) => el('a', { href, text, 'aria-current': id === current ? 'page' : null });

  const items = [link('/', 'Events', 'home')];
  if (session) items.push(link('/tickets.html', 'My tickets', 'tickets'));
  if (session?.user.role === 'staff') items.push(link('/checkin.html', 'Check-in', 'checkin'));
  if (session?.user.role === 'organizer') items.push(link('/organizer.html', 'Organizer', 'organizer'));

  if (session) {
    items.push(el('span', { class: 'who', text: session.user.name || session.user.email }));
    items.push(
      el('button', {
        type: 'button',
        text: 'Log out',
        onclick: () => {
          logout();
          location.href = '/';
        },
      }),
    );
  } else {
    items.push(link('/login.html', 'Log in', 'login'));
  }
  clear(header, el('a', { class: 'brand', href: '/', text: 'Event Ticketing' }), el('nav', { 'aria-label': 'Main' }, items));
}

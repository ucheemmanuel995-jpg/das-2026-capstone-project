// One event: its ticket tiers, a quantity picker, and checkout with a seat-hold countdown.
import { ApiError, createBooking, getEvent, joinWaitlist, pay } from '../api.js';
import { formatCountdown, formatDate, formatMoney, plural } from '../format.js';
import { renderHeader } from '../layout.js';
import { getSession, loginUrl } from '../session.js';
import { badge, clear, el, field, loading, setTitle, showMessage } from '../ui.js';

renderHeader('event');

const view = document.getElementById('event-view');
const eventId = new URLSearchParams(location.search).get('id');
const MAX_TICKETS = 10;

let timer = null;
const stopTimer = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

async function show() {
  stopTimer();
  if (!eventId) {
    clear(view, el('p', { class: 'message error', role: 'alert', text: 'No event was chosen.' }));
    return;
  }
  loading(view);
  try {
    const { event } = await getEvent(eventId);
    setTitle(event.title);
    renderEvent(event);
  } catch (error) {
    clear(view, el('p', { class: 'message error', role: 'alert', text: error.code === 'NOT_FOUND' ? 'This event does not exist.' : `Could not load the event: ${error.message}` }));
  }
}

function renderEvent(event) {
  const checkout = el('section', { id: 'checkout', 'aria-live': 'polite' });
  clear(
    view,
    el('h1', { text: event.title }),
    el('p', { class: 'meta', text: `${event.city} · ${event.venue}` }),
    el('p', { class: 'meta' }, [el('time', { datetime: event.startsAt, text: formatDate(event.startsAt) })]),
    el('h2', { text: 'Tickets' }),
    el('ul', { class: 'tier-list' }, event.tiers.map((tier) => tierRow(tier, event, checkout))),
    checkout,
  );
}

function tierRow(tier, event, checkout) {
  const soldOut = tier.seatsLeft === 0;
  const max = Math.min(MAX_TICKETS, tier.seatsLeft); // never above 10 and never above the seats left
  const message = el('div', { class: 'tier-message' });
  const quantity = el('input', { type: 'number', min: 1, max: Math.max(max, 1), step: 1, value: 1, disabled: soldOut, inputmode: 'numeric' });
  const book = el('button', { type: 'submit', class: 'primary', disabled: soldOut, text: soldOut ? 'Sold out' : 'Book' });

  const form = el('form', { class: 'tier-form', novalidate: true }, [
    soldOut ? null : field(`Number of tickets (${tier.name})`, quantity, { hint: `1 to ${max}` }),
    book,
  ]);

  form.addEventListener('submit', async (submitEvent) => {
    submitEvent.preventDefault();
    if (soldOut) return;
    if (!getSession()) {
      location.href = loginUrl(); // booking needs an account; we come straight back here afterwards
      return;
    }
    const count = Number(quantity.value);
    if (quantity.value.trim() === '' || !Number.isInteger(count) || count < 1 || count > max) {
      showMessage(message, 'error', `Choose a whole number of tickets from 1 to ${max}.`);
      quantity.focus();
      return;
    }
    book.disabled = true;
    showMessage(message, 'info', 'Holding your seats…');
    try {
      const { booking } = await createBooking({ tierId: tier.id, quantity: count });
      showMessage(message, 'success', 'Seats held. Complete payment below.');
      renderCheckout(checkout, booking, event);
    } catch (error) {
      if (error.code === 'UNAUTHENTICATED') {
        location.href = loginUrl();
        return;
      }
      showMessage(message, 'error', error.code === 'SOLD_OUT' ? `${error.message}. Someone else may have just taken them.` : error.message);
      if (error.code === 'SOLD_OUT') await refreshTiersAfterSoldOut();
    } finally {
      book.disabled = false;
    }
  });

  // A sold-out tier offers the waitlist: seats that free up are offered to the line, first come first served.
  const waitlistMessage = el('div', { class: 'tier-message' });
  const joinButton = el('button', {
    type: 'button',
    text: 'Join waitlist',
    onclick: async () => {
      if (!getSession()) {
        location.href = loginUrl();
        return;
      }
      joinButton.disabled = true;
      try {
        const { entry } = await joinWaitlist(tier.id);
        showMessage(waitlistMessage, 'success', entry.status === 'offered' ? 'A seat is being held for you. Open "My tickets" to accept it.' : `You are number ${entry.position} in line. We will offer you a seat if one frees up; see "My tickets".`);
      } catch (error) {
        joinButton.disabled = error.code === 'ALREADY_ON_WAITLIST';
        showMessage(waitlistMessage, error.code === 'ALREADY_ON_WAITLIST' ? 'You are already on the waitlist for this tier.' : error.message === undefined ? 'Something went wrong.' : error.message);
        if (error.code === 'NOT_SOLD_OUT') await refreshTiersAfterSoldOut();
      }
    },
  });

  return el('li', { class: `tier${soldOut ? ' sold-out' : ''}` }, [
    el('div', { class: 'tier-head' }, [
      el('h3', { text: tier.name }),
      el('p', { class: 'price', text: formatMoney(tier.priceCents) }),
      soldOut ? badge('Sold out', 'danger') : badge(`${plural(tier.seatsLeft, 'seat')} left`, tier.seatsLeft <= 10 ? 'warning' : 'neutral'),
    ]),
    form,
    soldOut ? joinButton : null,
    soldOut ? waitlistMessage : null,
    message,
  ]);
}

async function refreshTiersAfterSoldOut() {
  try {
    const { event } = await getEvent(eventId);
    const tiers = view.querySelector('.tier-list');
    const checkout = document.getElementById('checkout');
    if (tiers) tiers.replaceChildren(...event.tiers.map((tier) => tierRow(tier, event, checkout)));
  } catch {
    /* the message already on screen is enough */
  }
}

function renderCheckout(container, booking, event) {
  stopTimer();
  const status = el('div', { class: 'message-area' });
  const countdown = el('span', { class: 'countdown', role: 'timer', 'aria-label': 'Time left to pay' });
  const method = (value, text, checked) => {
    const id = `method-${value}`;
    return el('div', { class: 'field checkbox' }, [el('input', { type: 'radio', name: 'paymentMethod', id, value, checked }), el('label', { for: id, text })]);
  };
  const payButton = el('button', { type: 'submit', class: 'primary', text: `Pay ${formatMoney(booking.amountCents)}` });
  const form = el('form', { class: 'pay-form', novalidate: true }, [
    el('fieldset', {}, [
      el('legend', { text: 'Mock card (no real card is used)' }),
      method('mock_success', 'Test card that is approved', true),
      method('mock_declined', 'Test card that is declined', false),
    ]),
    payButton,
  ]);

  // The real server adds expiresAt in Build 8 (hold expiry). Until a booking has one there is no countdown.
  const expiresAt = booking.expiresAt ? Date.parse(booking.expiresAt) : null;
  const tick = () => {
    if (expiresAt === null) return;
    const left = expiresAt - Date.now();
    countdown.textContent = formatCountdown(left);
    if (left <= 0) {
      stopTimer();
      payButton.disabled = true;
      showMessage(status, 'error', 'Your seat hold has run out. Choose your tickets again.');
      status.append(el('button', { type: 'button', text: 'Choose tickets again', onclick: show }));
    }
  };

  form.addEventListener('submit', async (submitEvent) => {
    submitEvent.preventDefault();
    payButton.disabled = true;
    showMessage(status, 'info', 'Processing payment…');
    const paymentMethod = form.elements.paymentMethod.value;
    try {
      const { booking: paid } = await pay(booking.reference, { paymentMethod });
      stopTimer();
      clear(
        container,
        el('h2', { text: 'Payment received' }),
        el('p', { class: 'message success', role: 'status', text: `You're going to ${event.title}.` }),
        el('p', {}, ['Your booking reference is ', el('strong', { class: 'reference', text: paid.reference }), '. Say it at the door.']),
        el('p', { text: `${plural(paid.quantity, 'ticket')} · ${formatMoney(paid.amountCents)}` }),
        el('p', {}, [el('a', { href: `/event.html?id=${encodeURIComponent(event.id)}`, text: 'Back to the event' })]),
      );
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PAYMENT_DECLINED') {
        showMessage(status, 'error', 'Your card was declined. Nothing was charged and your seats are still held. Try again, with another card if you can.');
      } else if (error.code === 'BOOKING_EXPIRED') {
        stopTimer();
        showMessage(status, 'error', 'Your seat hold has run out. Choose your tickets again.');
        status.append(el('button', { type: 'button', text: 'Choose tickets again', onclick: show }));
        return;
      } else {
        showMessage(status, 'error', `Payment failed: ${error.message}`);
      }
      if (expiresAt === null || expiresAt > Date.now()) payButton.disabled = false; // let the person try again
    }
  });

  clear(
    container,
    el('h2', { text: 'Checkout' }),
    el('p', { text: `${plural(booking.quantity, 'ticket')} · ${booking.tierName} · ${formatMoney(booking.amountCents)}` }),
    expiresAt === null ? el('p', { class: 'hold', text: 'Your seats are held while you pay.' }) : el('p', { class: 'hold' }, ['Your seats are held for ', countdown, '.']),
    form,
    status,
  );
  tick();
  timer = setInterval(tick, 1000);
  container.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  container.querySelector('input[type="radio"]')?.focus();
}

show();

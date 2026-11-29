// My tickets: only the logged-in person's bookings and waitlist places.
//  - a pending booking shows how long the seats are held, and can be paid or cancelled
//  - cancelling a paid booking first shows the refund amount and asks to confirm
//  - a waitlist offer shows a countdown and an Accept button
import { ApiError, acceptOffer, cancelBooking, leaveWaitlist, listMyBookings, listMyWaitlist, pay, previewRefund } from '../api.js';
import { formatCountdown, formatDate, formatMoney, plural } from '../format.js';
import { renderHeader } from '../layout.js';
import { renderQrSvg } from '../qr.js';
import { getSession, loginUrl } from '../session.js';
import { badge, clear, el, loading, showMessage } from '../ui.js';

renderHeader('tickets');
const view = document.getElementById('view');
let timer = null;
const countdowns = [];

if (!getSession()) {
  location.href = loginUrl();
} else {
  load();
}

// One shared timer updates every countdown on the page; at zero the list is reloaded from the server.
function startTimer() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    let expired = false;
    for (const { node, until } of countdowns) {
      const left = until - Date.now();
      node.textContent = formatCountdown(left);
      if (left <= 0) expired = true;
    }
    if (expired) {
      clearInterval(timer);
      timer = null;
      setTimeout(load, 1500); // give the server's housekeeping job a moment, then show the true state
    }
  }, 1000);
}

function countdown(isoTime) {
  const until = Date.parse(isoTime);
  const node = el('strong', { class: 'countdown', text: formatCountdown(until - Date.now()) });
  countdowns.push({ node, until });
  return node;
}

async function load() {
  countdowns.length = 0;
  loading(view);
  try {
    const [{ bookings }, { entries }] = await Promise.all([listMyBookings(), listMyWaitlist()]);
    const parts = [];
    if (entries.length > 0) parts.push(el('section', {}, [el('h2', { text: 'Waitlist' }), el('ul', { class: 'booking-list' }, entries.map(waitlistRow))]));
    if (bookings.length > 0) parts.push(el('section', {}, [el('h2', { text: 'Bookings' }), el('ul', { class: 'booking-list' }, bookings.map(bookingRow))]));
    if (parts.length === 0) parts.push(el('p', { text: 'You have no bookings yet.' }), el('p', {}, [el('a', { href: '/', text: 'Find an event' })]));
    clear(view, ...parts);
    if (countdowns.length > 0) startTimer();
  } catch (error) {
    if (error.code === 'UNAUTHENTICATED') {
      location.href = loginUrl();
      return;
    }
    clear(view, el('p', { class: 'message error', role: 'alert', text: `Could not load your bookings: ${error.message}` }));
  }
}

const KIND = { pending: 'warning', paid: 'success', cancelled: 'neutral', checked_in: 'success', refunded: 'neutral' };

// Runs `work`, then reloads; a failure is shown under the row.
const runner = (status) => (work, working) => async () => {
  showMessage(status, 'info', working);
  try {
    await work();
    await load();
  } catch (error) {
    showMessage(status, 'error', error instanceof ApiError && error.code === 'PAYMENT_DECLINED' ? 'Your card was declined. The booking is still pending.' : error.message);
  }
};

function bookingRow(booking) {
  const status = el('div', { class: 'message-area' });
  const run = runner(status);
  const actions = el('div', { class: 'row-actions' });
  const confirmArea = el('div', { class: 'confirm-area' });

  // Cancelling: show what will be refunded, and only cancel when the person confirms.
  const askToCancel = async () => {
    showMessage(status, 'info', 'Checking the refund…');
    try {
      const { refund } = await previewRefund(booking.reference);
      clear(status);
      const text = booking.status === 'pending'
        ? 'Cancel this unpaid booking? Nothing was charged.'
        : refund.refundCents > 0
          ? `If you cancel now you get ${formatMoney(refund.refundCents)} back (${refund.percent}% of ${formatMoney(refund.amountCents)}). The seats are released.`
          : `If you cancel now you get nothing back (0% of ${formatMoney(refund.amountCents)}). The seats are released.`;
      clear(
        confirmArea,
        el('p', { class: 'message warning', role: 'alert', text }),
        el('div', { class: 'row-actions' }, [
          el('button', { type: 'button', class: 'danger', text: 'Yes, cancel the booking', onclick: run(() => cancelBooking(booking.reference), 'Cancelling…') }),
          el('button', { type: 'button', text: 'Keep my booking', onclick: () => clear(confirmArea) }),
        ]),
      );
    } catch (error) {
      showMessage(status, 'error', error.code === 'EVENT_STARTED' ? 'This event has already started, so the booking can no longer be cancelled.' : error.message);
    }
  };

  if (booking.status === 'pending') {
    actions.append(el('button', { type: 'button', class: 'primary', text: `Pay ${formatMoney(booking.amountCents)}`, onclick: run(() => pay(booking.reference, { paymentMethod: 'mock_success' }), 'Processing payment…') }));
  }
  if (booking.status === 'pending' || booking.status === 'paid') {
    actions.append(el('button', { type: 'button', text: 'Cancel booking', onclick: askToCancel }));
  }

  const refundLine = booking.status === 'refunded' ? el('p', { text: `Refunded ${formatMoney(booking.refundCents)}.` }) : null;
  const expiredNote = booking.status === 'cancelled' && booking.cancelReason === 'expired' ? el('p', { class: 'meta', text: 'Cancelled because it was not paid in time.' }) : null;
  const hold = booking.status === 'pending' && booking.expiresAt ? el('p', { class: 'hold' }, ['Seats held for ', countdown(booking.expiresAt), '.']) : null;

  // The QR code holds a signed ticket code (reference + issue time only, no personal data). Staff scan it at the door.
  const ticket = booking.ticketCode
    ? el('div', { class: 'ticket' }, [
        el('div', { class: 'qr' }, [renderQrSvg(booking.ticketCode, { scale: 5, label: `Ticket QR code for booking ${booking.reference}` })]),
        el('p', { class: 'meta', text: booking.status === 'checked_in' ? `Checked in at ${formatDate(booking.checkedInAt)}.` : 'Show this code at the door.' }),
      ])
    : null;

  return el('li', {}, [
    el('h3', { text: booking.event?.title ?? 'Event' }),
    el('p', { class: 'meta', text: booking.event ? `${booking.event.city} · ${formatDate(booking.event.startsAt)}` : '' }),
    el('p', { text: `${plural(booking.quantity, 'ticket')} · ${booking.tierName ?? ''} · ${formatMoney(booking.amountCents)}` }),
    el('p', {}, ['Reference ', el('strong', { class: 'reference', text: booking.reference }), ' ', badge(booking.status.replace('_', ' '), KIND[booking.status] ?? 'neutral')]),
    ticket,
    hold,
    refundLine,
    expiredNote,
    actions,
    confirmArea,
    status,
  ]);
}

function waitlistRow(entry) {
  const status = el('div', { class: 'message-area' });
  const run = runner(status);
  const offered = entry.status === 'offered';
  return el('li', {}, [
    el('h3', { text: entry.event?.title ?? 'Event' }),
    el('p', { class: 'meta', text: `${entry.tierName ?? ''}` }),
    offered
      ? el('p', { class: 'hold' }, ['A seat is being held for you. Accept within ', countdown(entry.offerExpiresAt), '.'])
      : el('p', { text: `You are number ${entry.position} in line.` }),
    el('div', { class: 'row-actions' }, [
      offered ? el('button', { type: 'button', class: 'primary', text: 'Accept the seat', onclick: run(() => acceptOffer(entry.id), 'Accepting…') }) : null,
      el('button', { type: 'button', text: offered ? 'No thanks' : 'Leave the waitlist', onclick: run(() => leaveWaitlist(entry.id), 'Leaving…') }),
    ]),
    status,
  ]);
}

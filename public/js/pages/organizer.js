// Organizer dashboard: my events (drafts too), create an event, add tiers, publish or unpublish.
// The links are only shown to organizers, but the server refuses everyone else anyway.
import { addTier, createEvent, listMyEvents, publishEvent, unpublishEvent } from '../api.js';
import { formatDate, formatMoney, nairaToCents, plural } from '../format.js';
import { renderHeader } from '../layout.js';
import { getSession, loginUrl } from '../session.js';
import { badge, clear, el, field, loading, showMessage } from '../ui.js';

renderHeader('organizer');
const view = document.getElementById('view');
const session = getSession();

if (!session) {
  location.href = loginUrl();
} else if (session.user.role !== 'organizer') {
  clear(view, el('p', { class: 'message error', role: 'alert', text: 'This page is for organizers.' }));
} else {
  load();
}

async function load() {
  loading(view);
  try {
    const { events } = await listMyEvents();
    clear(
      view,
      el('div', { class: 'two-col' }, [
        el('section', {}, [el('h2', { text: 'Your events' }), events.length === 0 ? el('p', { text: 'You have not created an event yet.' }) : el('ul', { class: 'my-events' }, events.map(eventRow))]),
        el('section', {}, [el('h2', { text: 'Create an event' }), createForm()]),
      ]),
    );
  } catch (error) {
    if (error.code === 'UNAUTHENTICATED') location.href = loginUrl();
    else clear(view, el('p', { class: 'message error', role: 'alert', text: `Could not load your events: ${error.message}` }));
  }
}

function createForm() {
  const status = el('div', { class: 'message-area' });
  const title = el('input', { type: 'text', name: 'title', maxlength: 200 });
  const city = el('input', { type: 'text', name: 'city', maxlength: 100 });
  const venue = el('input', { type: 'text', name: 'venue', maxlength: 200 });
  const startsAt = el('input', { type: 'datetime-local', name: 'startsAt' });
  const form = el('form', { class: 'stack-form', novalidate: true }, [
    field('Title', title), field('City', city), field('Venue', venue), field('Starts at', startsAt),
    el('button', { type: 'submit', class: 'primary', text: 'Create draft event' }),
  ]);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!title.value.trim() || !city.value.trim() || !startsAt.value) {
      showMessage(status, 'error', 'Title, city and start time are required.');
      return;
    }
    try {
      await createEvent({ title: title.value.trim(), city: city.value.trim(), venue: venue.value.trim(), startsAt: new Date(startsAt.value).toISOString() });
      await load();
    } catch (error) {
      showMessage(status, 'error', error.message);
    }
  });
  return el('div', {}, [form, status]);
}

function eventRow(event) {
  const status = el('div', { class: 'message-area' });
  const act = (work, working) => async () => {
    showMessage(status, 'info', working);
    try {
      await work();
      await load();
    } catch (error) {
      showMessage(status, 'error', error.message);
    }
  };

  const name = el('input', { type: 'text', name: 'tierName', maxlength: 100 });
  const price = el('input', { type: 'text', name: 'tierPrice', inputmode: 'decimal' });
  const capacity = el('input', { type: 'number', name: 'tierCapacity', min: 1, step: 1, inputmode: 'numeric' });
  const tierForm = el('form', { class: 'tier-form', novalidate: true }, [
    field('Tier name', name), field('Price (whole naira)', price), field('Capacity', capacity),
    el('button', { type: 'submit', text: 'Add tier' }),
  ]);
  tierForm.addEventListener('submit', async (submitEvent) => {
    submitEvent.preventDefault();
    let priceCents = null;
    try {
      priceCents = nairaToCents(price.value);
    } catch {
      /* handled below */
    }
    if (priceCents === null) {
      showMessage(status, 'error', 'Enter the price as a whole number of naira, for example 5000 (0 for free).');
      return;
    }
    const seats = Number(capacity.value);
    if (!name.value.trim() || !Number.isInteger(seats) || seats < 1) {
      showMessage(status, 'error', 'Give the tier a name and a capacity of at least 1.');
      return;
    }
    await act(() => addTier(event.id, { name: name.value.trim(), priceCents, capacity: seats }), 'Adding the tier…')();
  });

  const published = event.status === 'published';
  return el('li', {}, [
    el('h3', {}, [event.title, ' ', badge(event.status, published ? 'success' : 'neutral')]),
    el('p', { class: 'meta', text: `${event.city} · ${formatDate(event.startsAt)}` }),
    el('ul', {}, event.tiers.map((tier) => el('li', { text: `${tier.name}: ${formatMoney(tier.priceCents)}, ${plural(tier.capacity - tier.seatsLeft, 'ticket')} sold of ${tier.capacity}` }))),
    el('div', { class: 'row-actions' }, [
      published
        ? el('button', { type: 'button', text: 'Unpublish', onclick: act(() => unpublishEvent(event.id), 'Unpublishing…') })
        : el('button', { type: 'button', class: 'primary', text: 'Publish', onclick: act(() => publishEvent(event.id), 'Publishing…') }),
      published ? el('a', { href: `/event.html?id=${encodeURIComponent(event.id)}`, text: 'View public page' }) : null,
    ]),
    published ? null : el('details', {}, [el('summary', { text: 'Add a ticket tier' }), tierForm]),
    status,
  ]);
}

// Browse, search, filter and sort events.
import { listEvents } from '../api.js';
import { formatDate, formatMoney, nairaToCents, plural } from '../format.js';
import { renderHeader } from '../layout.js';
import { badge, clear, el, field, loading, showMessage } from '../ui.js';

renderHeader('home');

const form = document.getElementById('filters');
const status = document.getElementById('results-status');
const list = document.getElementById('results');

const controls = {
  q: el('input', { type: 'search', name: 'q', autocomplete: 'off' }),
  city: el('select', { name: 'city' }, [el('option', { value: '', text: 'All cities' })]),
  maxPrice: el('input', { type: 'number', name: 'maxPrice', min: 0, step: 1, inputmode: 'numeric' }),
  sortBy: el('select', { name: 'sortBy' }, [
    el('option', { value: 'date', text: 'Date (soonest first)' }),
    el('option', { value: 'price', text: 'Price (cheapest first)' }),
    el('option', { value: 'availability', text: 'Seats left (most first)' }),
  ]),
  onlyAvailable: el('input', { type: 'checkbox', name: 'onlyAvailable', id: 'only-available' }),
};

buildForm();
function buildForm() {
  form.append(
    field('Search title or venue', controls.q),
    field('City', controls.city),
    field('Maximum price (₦)', controls.maxPrice, { hint: 'Compared with the cheapest ticket of each event' }),
    field('Sort by', controls.sortBy),
    el('div', { class: 'field checkbox' }, [controls.onlyAvailable, el('label', { for: 'only-available', text: 'Only events with seats left' })]),
    el('button', { type: 'submit', class: 'primary', text: 'Search' }),
    el('button', { type: 'reset', text: 'Clear' }),
  );
}

function readFilters() {
  const params = { sortBy: controls.sortBy.value };
  if (controls.q.value.trim()) params.q = controls.q.value.trim();
  if (controls.city.value) params.city = controls.city.value;
  const max = nairaToCents(controls.maxPrice.value); // throws a RangeError for text like "abc" or "12.5"
  if (max !== null) params.maxPriceCents = max;
  if (controls.onlyAvailable.checked) params.onlyAvailable = true;
  return params;
}

function card(event) {
  const soldOut = event.seatsLeft === 0;
  return el('li', { class: 'card' }, [
    el('h2', {}, [el('a', { href: `/event.html?id=${encodeURIComponent(event.id)}`, text: event.title })]),
    el('p', { class: 'meta', text: `${event.city} · ${event.venue}` }),
    el('p', { class: 'meta' }, [el('time', { datetime: event.startsAt, text: formatDate(event.startsAt) })]),
    el('p', { class: 'price-line' }, [
      event.minPriceCents === null ? 'No tickets yet' : `From ${formatMoney(event.minPriceCents)}`,
      ' ',
      soldOut ? badge('Sold out', 'danger') : badge(`${plural(event.seatsLeft, 'seat')} left`, event.seatsLeft <= 10 ? 'warning' : 'neutral'),
    ]),
  ]);
}

let latest = 0; // ignore a slow answer that arrives after a newer search
async function search() {
  let params;
  try {
    params = readFilters();
  } catch (error) {
    clear(list);
    showMessage(status, 'error', error.message);
    return;
  }
  const mine = ++latest;
  loading(status, 'Searching…');
  try {
    const { events } = await listEvents(params);
    if (mine !== latest) return;
    clear(list, events.map(card));
    showMessage(status, 'info', events.length === 0 ? 'No events match. Try clearing a filter.' : `${plural(events.length, 'event')} found`);
  } catch (error) {
    if (mine !== latest) return;
    clear(list);
    showMessage(status, 'error', `Could not load events: ${error.message}`);
  }
}

async function start() {
  loading(status);
  try {
    const { events } = await listEvents({}); // the unfiltered list tells us which cities exist
    for (const city of [...new Set(events.map((event) => event.city))].sort()) {
      controls.city.append(el('option', { value: city, text: city }));
    }
  } catch (error) {
    showMessage(status, 'error', `Could not load events: ${error.message}`);
    return;
  }
  await search();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  search();
});
form.addEventListener('reset', () => setTimeout(search)); // after the browser has cleared the fields
controls.sortBy.addEventListener('change', search);
controls.city.addEventListener('change', search);
controls.onlyAvailable.addEventListener('change', search);

start();

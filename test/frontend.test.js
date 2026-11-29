// The browser code is plain ES modules, so the parts that do not need a page can be tested here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatCountdown, formatMoney, nairaToCents, plural } from '../public/js/format.js';
import { ApiError, createMockApi, HOLD_MINUTES } from '../public/js/mockApi.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const filesIn = (directory) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesIn(path) : [path];
  });
const read = (path) => readFileSync(path, 'utf8');
const mock = (options = {}) => createMockApi({ latencyMs: 0, ...options });

describe('formatMoney (the one place prices are formatted)', () => {
  it('shows whole naira without decimals and groups thousands', () => {
    assert.equal(formatMoney(250_000), '₦2,500');
    assert.equal(formatMoney(100), '₦1');
    assert.equal(formatMoney(2_000_000), '₦20,000');
    assert.equal(formatMoney(123_456_700), '₦1,234,567');
  });
  it('shows kobo only when there are some', () => {
    assert.equal(formatMoney(250_050), '₦2,500.50');
    assert.equal(formatMoney(5), '₦0.05');
  });
  it('shows free tickets as "Free" and refuses anything that is not whole cents', () => {
    assert.equal(formatMoney(0), 'Free');
    assert.equal(formatMoney(0, { freeLabel: '₦0' }), '₦0');
    for (const bad of [-1, 1.5, '100', null, undefined, NaN]) assert.throws(() => formatMoney(bad), TypeError);
  });
});

describe('other formatting', () => {
  it('turns typed naira into cents', () => {
    assert.equal(nairaToCents('5000'), 500_000);
    assert.equal(nairaToCents(' 0 '), 0);
    assert.equal(nairaToCents(''), null);
    for (const bad of ['abc', '12.5', '-3', '1e3']) assert.throws(() => nairaToCents(bad), RangeError);
  });
  it('formats a countdown and never goes negative', () => {
    assert.equal(formatCountdown(10 * 60_000), '10:00');
    assert.equal(formatCountdown(65_001), '01:06');
    assert.equal(formatCountdown(999), '00:01');
    assert.equal(formatCountdown(-5000), '00:00');
  });
  it('pluralises', () => {
    assert.equal(plural(1, 'ticket'), '1 ticket');
    assert.equal(plural(2, 'ticket'), '2 tickets');
  });
});

describe('mock API: search, filter and sort (S05)', () => {
  const titles = async (params) => (await mock().listEvents(params)).events.map((e) => e.title);

  it('lists every event by date by default, ties by title', async () => {
    const all = await titles({});
    assert.equal(all.length, 7);
    assert.deepEqual(all.slice(0, 2), ['Lagos Rock Fest', 'Lagos Tech Meetup']); // same date: 09:00 then 17:00
  });
  it('ignores case in search and city', async () => {
    assert.deepEqual(await titles({ q: 'JAZZ' }), ['Abuja Jazz Night']);
    assert.deepEqual(await titles({ q: 'yaba' }), ['Lagos Tech Meetup']);
    assert.equal((await titles({ city: 'LAGOS' })).length, 3);
  });
  it('filters by maximum price of the cheapest tier, and by inclusive dates', async () => {
    assert.deepEqual(await titles({ maxPriceCents: 0 }), ['Port Harcourt Food Fair']);
    assert.deepEqual(await titles({ from: '2026-12-05', to: '2026-12-05' }), ['Lagos Rock Fest', 'Lagos Tech Meetup']);
  });
  it('can hide events with no seats left', async () => {
    const available = await titles({ onlyAvailable: true });
    assert.equal(available.includes('Last Ticket Show'), false);
    assert.equal(available.length, 6);
  });
  it('sorts by price and by availability', async () => {
    assert.equal((await titles({ sortBy: 'price' }))[0], 'Port Harcourt Food Fair');
    assert.equal((await titles({ sortBy: 'availability' }))[0], 'Port Harcourt Food Fair'); // 400 seats left
    assert.equal((await titles({ sortBy: 'availability' })).at(-1), 'Last Ticket Show');
  });
  it('rejects bad parameters with VALIDATION', async () => {
    for (const params of [{ sortBy: 'x' }, { from: 'nope' }, { maxPriceCents: 1.5 }, { maxPriceCents: -1 }]) {
      await assert.rejects(mock().listEvents(params), { code: 'VALIDATION' });
    }
  });
  it('returns the same fields as the real API', async () => {
    const [event] = (await mock().listEvents({ q: 'jazz' })).events;
    assert.deepEqual(Object.keys(event), ['id', 'title', 'city', 'venue', 'startsAt', 'status', 'tierCount', 'minPriceCents', 'seatsLeft', 'tiers']);
    assert.deepEqual(Object.keys(event.tiers[0]), ['id', 'name', 'priceCents', 'capacity', 'seatsLeft']);
  });
});

describe('mock API: booking and paying (S06, S07, screen checks)', () => {
  it('marks the sold-out tier with 0 seats left and refuses to book it', async () => {
    const api = mock();
    const { event } = await api.getEvent('ev-lagos-tech');
    const vip = event.tiers.find((tier) => tier.name === 'VIP');
    assert.equal(vip.seatsLeft, 0);
    await assert.rejects(api.createBooking({ tierId: vip.id, quantity: 1 }), { code: 'SOLD_OUT', status: 409 });
  });
  it('books 2 of 3 seats and leaves 1; asking for 2 more is SOLD_OUT and changes nothing', async () => {
    const api = mock({ events: [{ id: 'e', title: 'T', city: 'C', venue: 'V', startsAt: '2026-12-01T10:00:00Z', tiers: [{ id: 't', name: 'G', priceCents: 1000, capacity: 3, sold: 0 }] }] });
    const { booking } = await api.createBooking({ tierId: 't', quantity: 2 });
    assert.equal(booking.status, 'pending');
    assert.equal(booking.amountCents, 2000);
    assert.equal((await api.getEvent('e')).event.tiers[0].seatsLeft, 1);
    await assert.rejects(api.createBooking({ tierId: 't', quantity: 2 }), { code: 'SOLD_OUT' });
    assert.equal((await api.getEvent('e')).event.tiers[0].seatsLeft, 1);
  });
  it('rejects quantities 0, 11, 1.5, "2" and a missing tier', async () => {
    const api = mock();
    for (const quantity of [0, 11, 1.5, '2', undefined]) {
      await assert.rejects(api.createBooking({ tierId: 'tier-jazz-general', quantity }), { code: 'VALIDATION' });
    }
    await assert.rejects(api.createBooking({ tierId: 'nope', quantity: 1 }), { code: 'NOT_FOUND' });
  });
  it('pays a booking, and a declined card leaves it pending so the person can try again', async () => {
    const api = mock();
    const { booking } = await api.createBooking({ tierId: 'tier-jazz-general', quantity: 1 });
    await assert.rejects(api.pay(booking.reference, { paymentMethod: 'mock_declined' }), (error) => error instanceof ApiError && error.code === 'PAYMENT_DECLINED' && error.status === 402);
    const paid = await api.pay(booking.reference, { paymentMethod: 'mock_success' });
    assert.equal(paid.booking.status, 'paid');
    await assert.rejects(api.pay(booking.reference), { code: 'INVALID_TRANSITION' });
  });
  it('holds seats for the hold time, then gives them back and refuses payment (BOOKING_EXPIRED)', async () => {
    let clock = Date.parse('2026-12-01T10:00:00Z');
    const api = mock({ now: () => clock, events: [{ id: 'e', title: 'T', city: 'C', venue: 'V', startsAt: '2026-12-30T10:00:00Z', tiers: [{ id: 't', name: 'G', priceCents: 1000, capacity: 1, sold: 0 }] }] });
    const { booking } = await api.createBooking({ tierId: 't', quantity: 1 });
    assert.equal(Date.parse(booking.expiresAt) - Date.parse(booking.createdAt), HOLD_MINUTES * 60_000);
    assert.equal((await api.getEvent('e')).event.seatsLeft, 0);
    clock += HOLD_MINUTES * 60_000;
    await assert.rejects(api.pay(booking.reference), { code: 'BOOKING_EXPIRED' });
    assert.equal((await api.getEvent('e')).event.seatsLeft, 1);
  });
});

describe('page code rules (Build 6 prompt)', () => {
  const jsFiles = filesIn(join(PUBLIC, 'js')).filter((file) => file.endsWith('.js') && !file.endsWith('qr.js'));
  const pageFiles = filesIn(join(PUBLIC, 'js', 'pages'));

  it('only api.js calls fetch()', () => {
    for (const file of jsFiles) {
      if (file.endsWith('/api.js') || file.endsWith('\\api.js')) continue;
      assert.doesNotMatch(read(file).replace(/\/\/.*$/gm, ''), /\bfetch\s*\(/, `${file} must not call fetch`);
    }
  });
  it('never uses innerHTML, outerHTML, insertAdjacentHTML, document.write or eval', () => {
    for (const file of jsFiles) {
      assert.doesNotMatch(read(file).replace(/\/\/.*$/gm, ''), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/, file);
    }
  });
  it('has no inline scripts, inline handlers or inline styles in any page', () => {
    for (const file of filesIn(PUBLIC).filter((f) => f.endsWith('.html'))) {
      const html = read(file);
      assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/i, `${file}: inline <script>`);
      assert.doesNotMatch(html, /\son\w+\s*=/i, `${file}: inline event handler`);
      assert.doesNotMatch(html, /\sstyle\s*=/i, `${file}: inline style`);
      assert.match(html, /<html lang="en">/, `${file}: lang`);
      assert.match(html, /<meta name="viewport"/, `${file}: viewport`);
    }
  });
  it('formats money only through formatMoney', () => {
    for (const file of pageFiles) assert.doesNotMatch(read(file), /toFixed|toLocaleString\(|₦\$\{/, `${file} must use formatMoney`);
  });
});

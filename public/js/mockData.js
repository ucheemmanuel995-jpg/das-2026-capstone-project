// Fake events for Build 6. Same fields as the real API's tiers; "sold" is what has been bought so far.
// Build 7 stops using this file in the pages (they talk to the real API), but the tests still use it.

export const MOCK_EVENTS = [
  {
    id: 'ev-lagos-tech', title: 'Lagos Tech Meetup', city: 'Lagos', venue: 'Yaba Hub', startsAt: '2026-12-05T17:00:00.000Z',
    tiers: [
      { id: 'tier-tech-general', name: 'General', priceCents: 500_000, capacity: 100, sold: 40 },
      { id: 'tier-tech-vip', name: 'VIP', priceCents: 2_000_000, capacity: 10, sold: 10 }, // sold out
    ],
  },
  {
    id: 'ev-abuja-jazz', title: 'Abuja Jazz Night', city: 'Abuja', venue: 'Jabi Lake', startsAt: '2026-12-12T19:00:00.000Z',
    tiers: [{ id: 'tier-jazz-general', name: 'General', priceCents: 300_000, capacity: 200, sold: 120 }],
  },
  {
    id: 'ev-ph-food', title: 'Port Harcourt Food Fair', city: 'Port Harcourt', venue: 'Pleasure Park', startsAt: '2026-12-19T11:00:00.000Z',
    tiers: [{ id: 'tier-food-entry', name: 'Entry', priceCents: 0, capacity: 500, sold: 100 }],
  },
  {
    id: 'ev-lagos-rock', title: 'Lagos Rock Fest', city: 'Lagos', venue: 'Tafawa Balewa Square', startsAt: '2026-12-05T09:00:00.000Z',
    tiers: [
      { id: 'tier-rock-regular', name: 'Regular', priceCents: 800_000, capacity: 300, sold: 250 },
      { id: 'tier-rock-gold', name: 'Gold', priceCents: 1_500_000, capacity: 50, sold: 20 },
    ],
  },
  {
    id: 'ev-ibadan-book', title: 'Ibadan Book Fair', city: 'Ibadan', venue: 'Cultural Centre, Mokola', startsAt: '2027-01-16T10:00:00.000Z',
    tiers: [{ id: 'tier-book-day', name: 'Day pass', priceCents: 100_000, capacity: 400, sold: 10 }],
  },
  {
    id: 'ev-lagos-last', title: 'Last Ticket Show', city: 'Lagos', venue: 'Eko Arena', startsAt: '2026-12-31T20:00:00.000Z',
    tiers: [{ id: 'tier-last-ga', name: 'General', priceCents: 1_000_000, capacity: 2, sold: 2 }], // everything sold out
  },
  {
    id: 'ev-abuja-art', title: 'Abuja Art Walk', city: 'Abuja', venue: 'Wuse Market Square', startsAt: '2027-02-06T14:00:00.000Z',
    tiers: [
      { id: 'tier-art-early', name: 'Early bird', priceCents: 150_000, capacity: 30, sold: 28 },
      { id: 'tier-art-standard', name: 'Standard', priceCents: 250_000, capacity: 120, sold: 5 },
    ],
  },
];

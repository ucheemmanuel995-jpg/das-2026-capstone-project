// The domain rules in src/domain/inventory.js work on a plain in-memory "store".
// Services reuse those rules (instead of copying them) by loading the few rows
// a rule needs from the repository into a throw-away store, running the rule, and
// saving what changed back through the repository. If the rule throws, nothing
// is saved, so a failed operation leaves no partial change.

import { createStore } from '../domain/inventory.js';

export function loadStore({ events = [], tiers = [], bookings = [] } = {}) {
  const store = createStore();
  for (const event of events) store.events.set(event.id, event);
  for (const tier of tiers) store.tiers.set(tier.id, tier);
  for (const booking of bookings) {
    store.bookings.set(booking.id, booking);
    store.bookingsByReference.set(booking.reference, booking);
  }
  return store;
}

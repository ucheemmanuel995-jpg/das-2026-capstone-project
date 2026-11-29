// Seats that come back, and what happens to them.
//
// A seat is freed when a booking is cancelled or refunded, an unpaid hold runs out, or a waitlist offer
// is declined or runs out. Each of those first gives the seat back in the repository (atomically, once),
// and then asks this service to OFFER the freed seats to the people waiting, first in line first.
// An offer holds the seat: it is counted as sold, so nobody else can buy it until the offer ends.

import { systemClock } from '../lib/clock.js';

export const DEFAULT_HOLD_SECONDS = 10 * 60; // an unpaid booking holds its seats this long
export const DEFAULT_OFFER_SECONDS = 15 * 60; // a waitlist offer holds a seat this long

export function createSeatService(repository, { clock = systemClock, holdSeconds = DEFAULT_HOLD_SECONDS, offerSeconds = DEFAULT_OFFER_SECONDS } = {}) {
  const nowIso = () => clock.now().toISOString();
  const after = (seconds) => new Date(clock.now().getTime() + seconds * 1000).toISOString();

  const service = {
    holdExpiry: () => after(holdSeconds),
    offerExpiry: () => after(offerSeconds),

    // Offers every free seat in these tiers to the people waiting, in order. Returns the offers made.
    async offerFreedSeats(tierIds) {
      const offers = [];
      for (const tierId of new Set(tierIds)) {
        for (;;) {
          const entry = await repository.waitlist.offerNext(tierId, { offeredAt: nowIso(), offerExpiresAt: after(offerSeconds) });
          if (!entry) break; // nobody waiting, or no free seat left
          offers.push(entry);
        }
      }
      return offers;
    },

    // Unpaid bookings whose hold has ended become cancelled ("expired") and give their seats back, once.
    async expireStaleBookings() {
      const expired = [];
      for (const booking of await repository.bookings.listExpired(nowIso())) {
        // Only one caller can win this: if the booking was just paid or cancelled, the answer is null.
        const won = await repository.bookings.cancelReleasingSeats(booking.id, { reason: 'expired' });
        if (won) expired.push(won);
      }
      return expired;
    },

    // Offers that were not accepted in time: the held seat goes back and passes to the next person.
    async expireStaleOffers() {
      const expired = [];
      for (const entry of await repository.waitlist.listOffersDue(nowIso())) {
        const won = await repository.waitlist.expireOffer(entry.id, nowIso());
        if (won) expired.push(won);
      }
      return expired;
    },

    // One lazy expiry (a person tried to pay for a hold that has run out and the job has not run yet).
    async expireBooking(booking) {
      const won = await repository.bookings.cancelReleasingSeats(booking.id, { reason: 'expired' });
      if (won) await service.offerFreedSeats([won.tierId]);
      return won;
    },
  };
  return service;
}

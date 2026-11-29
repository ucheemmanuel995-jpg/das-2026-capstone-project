// THE BUG, ON PURPOSE. Used only by scripts/oversell-demo.js and test/oversell.test.js to show the
// problem the real repository fixes. Never import this from src/.
//
// It takes seats the way the Build 4 service did: read how many are sold, check, then write the new
// number back. Each `await` is a moment where another request can run, so many requests all read
// "0 sold, 1 seat left", all decide "there is room", and all write back "1 sold".
// (The CHECK (sold <= capacity) in the schema cannot catch this: every one of them writes the number 1.)

import { randomUUID } from 'node:crypto';

export function withNaiveSeatTaking(repository, db) {
  const setSold = db.prepare('UPDATE ticket_tiers SET sold = ? WHERE id = ?');
  return {
    ...repository,
    bookings: {
      ...repository.bookings,
      async createReservingSeats(booking) {
        const tier = await repository.tiers.get(booking.tierId); // 1. read
        await Promise.resolve(); //                                   (anything async lets other requests run here)
        if (tier.capacity - tier.sold < booking.quantity) return null; // 2. check
        setSold.run(tier.sold + booking.quantity, tier.id); //          3. write back an absolute number
        return repository.bookings.create({ ...booking, id: booking.id ?? randomUUID() });
      },
    },
  };
}

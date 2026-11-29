// Booking business operations: book, look up, pay, cancel.
// The booking life cycle comes from the domain state machine; seat counting and
// booking creation come from the domain inventory rules. Nothing here knows about HTTP.
//
// Concurrency (Build 5): many requests run at the same time, and every `await` is a point where
// another request can run. So this file never does "read the tier, check the seats, write the tier":
// two requests can both read "1 seat left". Taking seats, releasing seats and changing a booking's
// status are single atomic repository operations that check AND change in one step, and they tell
// us whether we won (see createReservingSeats, cancelReleasingSeats, transitionStatus).
//
// Privacy (Build 7): a booking can only be read, paid or cancelled by the person who made it.
// Someone else's reference answers FORBIDDEN (this is what the S13 acceptance criterion says;
// the Build 7 prompt says NOT_FOUND, see docs/ai-log.md).

import { DomainError } from '../domain/errors.js';
import { assertTransition } from '../domain/bookingStateMachine.js';
import { bookTickets } from '../domain/inventory.js';
import { calculateRefund } from '../domain/refundPolicy.js';
import { systemClock } from '../lib/clock.js';
import { signTicket } from '../lib/ticketToken.js';
import { loadStore } from './domainStore.js';
import { normalizeReference, requireActor, requireBody, requireId } from './validation.js';

const MAX_ATTEMPTS = 5;

export function createBookingService(repository, paymentGateway, { clock = systemClock, seatService, ticketSecret } = {}) {
  const nowIso = () => clock.now().toISOString();

  // What the API returns for a booking: the booking plus what a person needs to recognise it.
  async function present(booking) {
    const tier = await repository.tiers.get(booking.tierId);
    const event = tier && (await repository.events.get(tier.eventId));
    return {
      ...booking,
      // The signed code for the QR image. Only the owner ever gets a booking back, and only while it can admit someone.
      ...(ticketSecret && (booking.status === 'paid' || booking.status === 'checked_in') && { ticketCode: signTicket(booking.reference, { secret: ticketSecret, now: () => clock.now().getTime() }) }),
      tierName: tier?.name,
      event: event && { id: event.id, title: event.title, city: event.city, venue: event.venue, startsAt: event.startsAt },
    };
  }

  // Finds a booking and makes sure it belongs to the caller.
  async function getOwnBooking(actor, rawReference) {
    const booking = await repository.bookings.getByReference(normalizeReference(rawReference));
    if (!booking) throw new DomainError('NOT_FOUND', 'Booking not found');
    if (booking.userId !== actor.id) {
      throw new DomainError('FORBIDDEN', 'This booking belongs to someone else');
    }
    return booking;
  }

  // A booking has expired if its hold ran out, whether or not the maintenance job has cancelled it yet.
  const holdHasRunOut = (booking) =>
    (booking.status === 'pending' && booking.expiresAt !== undefined && booking.expiresAt <= nowIso()) ||
    (booking.status === 'cancelled' && booking.cancelReason === 'expired');

  // Money back for a charge we should not keep (the booking was lost in a race). Never throws.
  async function refundQuietly(charge, amountCents, reference) {
    try {
      return await paymentGateway.refund({ paymentId: charge.paymentId, amountCents, reference });
    } catch (error) {
      console.error(`Could not refund payment ${charge.paymentId}: ${error.message}`);
      return null;
    }
  }

  async function getEventOf(booking) {
    const tier = await repository.tiers.get(booking.tierId);
    return { tier, event: tier && (await repository.events.get(tier.eventId)) };
  }

  return {
    async bookTickets(actor, input) {
      requireActor(actor);
      const { tierId, quantity } = requireBody(input, ['tierId', 'quantity']);
      requireId(tierId, 'tierId');

      const tier = await repository.tiers.get(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      const event = await repository.events.get(tier.eventId);
      if (event?.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'Tickets can only be booked for a published event');
      }

      // While people are waiting for this tier, any seat that frees up belongs to the first of them.
      if ((await repository.waitlist.listWaiting(tierId)).length > 0) {
        throw new DomainError('SOLD_OUT', 'Seats that free up are offered to the waitlist first');
      }

      // The domain checks the quantity, prices the booking and picks a random reference. Its capacity check
      // looks at a snapshot that may already be out of date, so it is only a quick first filter: the
      // repository takes the seats atomically, and answers null if somebody else took them first.
      // Then we look again at the tier: if it is really full the domain now says SOLD_OUT; if not
      // (or if the reference was already used) we simply try again.
      let current = tier;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        const store = loadStore({ events: [event], tiers: [current] });
        const booked = bookTickets(store, tierId, actor.id, quantity); // throws VALIDATION or SOLD_OUT
        // The unpaid booking holds its seats only for a while; the clock (not new Date()) says when it started.
        const booking = { ...booked, createdAt: nowIso(), expiresAt: seatService.holdExpiry() };

        let saved;
        try {
          saved = await repository.bookings.createReservingSeats(booking);
        } catch (error) {
          if (error.code === 'DUPLICATE_REFERENCE') continue; // the seats were rolled back; new reference
          throw error;
        }
        if (saved) return present(saved);
        current = await repository.tiers.get(tierId);
      }
      throw new Error('Could not complete the booking, please try again');
    },

    async getBooking(actor, reference) {
      requireActor(actor);
      return present(await getOwnBooking(actor, reference));
    },

    // Only the caller's own bookings, newest first.
    async listMyBookings(actor) {
      requireActor(actor);
      const mine = await repository.bookings.list((booking) => booking.userId === actor.id);
      mine.reverse(); // the repository lists oldest first; reversing first makes ties (same millisecond) newest-first too
      mine.sort((a, b) => b.createdAt.localeCompare(a.createdAt)); // sort is stable
      return Promise.all(mine.map(present));
    },

    async payBooking(actor, reference, input) {
      requireActor(actor);
      const { paymentMethod } = requireBody(input, ['paymentMethod'], { optional: true });
      const booking = await getOwnBooking(actor, reference);

      // A hold that has run out cannot be paid. If the job has not got to it yet, end it now.
      if (holdHasRunOut(booking)) {
        if (booking.status === 'pending') await seatService.expireBooking(booking);
        throw new DomainError('BOOKING_EXPIRED', 'The seat hold ran out. Please book again.');
      }

      // Check the life cycle BEFORE charging: a cancelled or already paid booking is never charged.
      assertTransition(booking.status, 'paid');

      const result = await paymentGateway.charge({
        amountCents: booking.amountCents,
        reference: booking.reference,
        paymentMethod,
      });
      if (!result.approved) {
        // The booking is left exactly as it was (pending) so the attendee can try again.
        throw new DomainError('PAYMENT_DECLINED', 'The payment was declined. The booking is still pending; you can try again.');
      }

      // Only the request that still finds the booking pending can mark it paid.
      const paid = await repository.bookings.transitionStatus(booking.id, 'pending', 'paid', {
        paymentId: result.paymentId,
        paidAt: nowIso(),
      });
      if (!paid) {
        // We were charged but lost the race (the hold expired, the booking was cancelled, or another payment
        // won). Give the money back at once so the card is never charged for nothing, then say why.
        await refundQuietly(result, booking.amountCents, booking.reference);
        const latest = await repository.bookings.get(booking.id);
        if (holdHasRunOut(latest)) throw new DomainError('BOOKING_EXPIRED', 'The seat hold ran out. Your card was not charged.');
        assertTransition(latest.status, 'paid'); // throws INVALID_TRANSITION
        throw new Error('Could not record the payment, please try again');
      }
      return present(paid);
    },

    // What cancelling would give back, shown BEFORE the person confirms. Changes nothing.
    async previewRefund(actor, reference) {
      requireActor(actor);
      const booking = await getOwnBooking(actor, reference);
      if (booking.status === 'pending') return { refundCents: 0, percent: 0, amountCents: booking.amountCents, note: 'Unpaid: nothing was charged' };
      assertTransition(booking.status, 'cancelled'); // cancelled, refunded and checked-in bookings cannot be cancelled
      const { event } = await getEventOf(booking);
      const { refundCents, percent } = calculateRefund({ amountCents: booking.amountCents, startsAt: event.startsAt, now: clock.now() });
      return { refundCents, percent, amountCents: booking.amountCents };
    },

    // Cancels an unpaid booking, or a paid one with a refund by the policy. Either way the seats are
    // released exactly once and offered to the waitlist.
    async cancelBooking(actor, reference) {
      requireActor(actor);
      const booking = await getOwnBooking(actor, reference);
      assertTransition(booking.status, 'cancelled'); // already cancelled / refunded / checked in: rejected here

      let options = { from: 'pending', to: 'cancelled', reason: 'customer' };
      let refundCents = 0;
      if (booking.status === 'paid') {
        const { event } = await getEventOf(booking);
        ({ refundCents } = calculateRefund({ amountCents: booking.amountCents, startsAt: event.startsAt, now: clock.now() })); // EVENT_STARTED
        options = { from: 'paid', to: refundCents > 0 ? 'refunded' : 'cancelled', reason: 'customer', refundCents };
      }

      // Changing the status and giving the seats back is ONE atomic step, and only the request that still
      // finds the booking in its old status wins it. So the seats are released once, and the refund is
      // sent once, even if two cancels race.
      const cancelled = await repository.bookings.cancelReleasingSeats(booking.id, options);
      if (!cancelled) {
        const latest = await repository.bookings.get(booking.id);
        assertTransition(latest.status, 'cancelled'); // lost the race: INVALID_TRANSITION
        throw new Error('Could not cancel the booking, please try again');
      }

      let result = cancelled;
      if (refundCents > 0) {
        // The booking is already cancelled, so a gateway failure cannot undo that. It is logged and the booking
        // has no refundId, which is how a missing refund is found (see docs/ai-log.md, known limits).
        try {
          const { refundId } = await paymentGateway.refund({ paymentId: cancelled.paymentId, amountCents: refundCents, reference: cancelled.reference });
          result = await repository.bookings.update({ ...cancelled, refundId });
        } catch (error) {
          console.error(`Refund for booking ${cancelled.reference} failed: ${error.message}`);
        }
      }
      await seatService.offerFreedSeats([cancelled.tierId]);
      return present(result);
    },
  };
}

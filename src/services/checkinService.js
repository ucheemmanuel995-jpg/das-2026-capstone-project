// Staff check-in at the door.
//
// Order of checks: role -> is the code genuinely ours? -> which booking -> right event? -> state -> admit.
// Admitting is ONE atomic repository step (UPDATE ... WHERE status = 'paid'), so when two staff scan the
// same code at the same moment exactly one is admitted and the other is told it is a duplicate.

import { DomainError } from '../domain/errors.js';
import { systemClock } from '../lib/clock.js';
import { verifyTicket } from '../lib/ticketToken.js';
import { requireBody, requireId, requireRole } from './validation.js';

export function createCheckinService(repository, { ticketSecret, clock = systemClock }) {
  const nowIso = () => clock.now().toISOString();

  // What staff see: enough to admit the right people, and no personal data about the attendee.
  async function describe(booking) {
    const tier = await repository.tiers.get(booking.tierId);
    const event = tier && (await repository.events.get(tier.eventId));
    return {
      reference: booking.reference,
      status: booking.status,
      quantity: booking.quantity,
      tierName: tier?.name,
      event: event && { id: event.id, title: event.title },
      ...(booking.checkedInAt && { checkedInAt: booking.checkedInAt }),
    };
  }

  return {
    async checkIn(actor, input) {
      requireRole(actor, 'staff');
      const { code, eventId } = requireBody(input, ['code', 'eventId']);
      if (eventId !== undefined) requireId(eventId, 'eventId');

      const { reference } = verifyTicket(code, { secret: ticketSecret }); // forged / edited / made up: INVALID_TICKET
      const booking = await repository.bookings.getByReference(reference);
      if (!booking) throw new DomainError('INVALID_TICKET', 'This ticket code is not valid'); // signed by us, but the booking is gone

      const summary = await describe(booking);
      if (eventId !== undefined && summary.event?.id !== eventId) {
        throw new DomainError('WRONG_EVENT', `This ticket is for "${summary.event?.title}", not this event`, { ticket: summary });
      }
      if (booking.status === 'checked_in') {
        throw new DomainError('DUPLICATE_SCAN', `Already used at ${booking.checkedInAt}`, { checkedInAt: booking.checkedInAt });
      }
      if (booking.status === 'cancelled' || booking.status === 'refunded') {
        throw new DomainError('TICKET_CANCELLED', 'This booking was cancelled or refunded, so the ticket is no longer valid');
      }
      if (booking.status !== 'paid') {
        throw new DomainError('TICKET_NOT_PAID', 'This booking has not been paid');
      }

      // The one step that admits. Only a booking that is STILL paid can become checked in.
      const admitted = await repository.bookings.checkIn(booking.id, { checkedInAt: nowIso(), checkedInBy: actor.id });
      if (!admitted) {
        // Somebody (another door, or a refund) got there between our read and our write: say what happened.
        const latest = await repository.bookings.get(booking.id);
        if (latest.status === 'checked_in') {
          throw new DomainError('DUPLICATE_SCAN', `Already used at ${latest.checkedInAt}`, { checkedInAt: latest.checkedInAt });
        }
        throw new DomainError('TICKET_CANCELLED', 'This booking was cancelled or refunded, so the ticket is no longer valid');
      }
      return { admitted: true, ticket: await describe(admitted) };
    },
  };
}

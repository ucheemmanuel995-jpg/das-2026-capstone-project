// The waitlist for sold-out tiers: join, see my place or offer, accept an offer, leave.
// Strictly first come, first served. One entry is one ticket.

import { DomainError } from '../domain/errors.js';
import { newId, newReference } from '../domain/ids.js';
import { seatsLeft } from '../domain/inventory.js';
import { systemClock } from '../lib/clock.js';
import { requireActor, requireBody, requireId } from './validation.js';

const MAX_ATTEMPTS = 5;

export function createWaitlistService(repository, { clock = systemClock, seatService, bookingService }) {
  const nowIso = () => clock.now().toISOString();

  async function view(entry) {
    const tier = await repository.tiers.get(entry.tierId);
    const event = tier && (await repository.events.get(tier.eventId));
    const view = {
      ...entry,
      tierName: tier?.name,
      event: event && { id: event.id, title: event.title, city: event.city, startsAt: event.startsAt },
    };
    if (entry.status === 'waiting') {
      const line = await repository.waitlist.listWaiting(entry.tierId);
      view.position = line.findIndex((other) => other.id === entry.id) + 1;
    }
    return view;
  }

  async function getOwnEntry(actor, id) {
    const entry = await repository.waitlist.get(requireId(id, 'Waitlist id'));
    if (!entry) throw new DomainError('NOT_FOUND', 'Waitlist entry not found');
    if (entry.userId !== actor.id) throw new DomainError('FORBIDDEN', 'This waitlist entry belongs to someone else');
    return entry;
  }

  return {
    async join(actor, input) {
      requireActor(actor);
      const { tierId } = requireBody(input, ['tierId']);
      requireId(tierId, 'tierId');
      const tier = await repository.tiers.get(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      const event = await repository.events.get(tier.eventId);
      if (event?.status !== 'published') throw new DomainError('INVALID_STATE', 'The waitlist is only open for a published event');
      if (seatsLeft(tier) > 0) throw new DomainError('NOT_SOLD_OUT', 'This tier still has seats, so you can book it directly');

      let entry;
      try {
        entry = await repository.waitlist.join({ id: newId(), tierId, userId: actor.id, status: 'waiting', createdAt: nowIso() });
      } catch (error) {
        if (error.code === 'DUPLICATE_WAITLIST') throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on the waitlist for this tier');
        throw error;
      }
      // A seat may have been freed a moment ago: if so it is offered now (to whoever is first, maybe you).
      await seatService.offerFreedSeats([tierId]);
      return view(await repository.waitlist.get(entry.id));
    },

    // My places in line and my open offers.
    async listMine(actor) {
      requireActor(actor);
      const mine = (await repository.waitlist.listForUser(actor.id)).filter((e) => e.status === 'waiting' || e.status === 'offered');
      return Promise.all(mine.map(view));
    },

    async accept(actor, id) {
      requireActor(actor);
      const entry = await getOwnEntry(actor, id);
      if (entry.status === 'expired') throw new DomainError('OFFER_EXPIRED', 'This offer has run out');
      if (entry.status !== 'offered') {
        throw new DomainError('INVALID_STATE', entry.status === 'waiting' ? 'You have not been offered a seat yet' : `This waitlist entry is ${entry.status}`);
      }
      // The deadline has passed: end the offer now (the seat goes to the next person) and refuse.
      if (entry.offerExpiresAt <= nowIso()) {
        await repository.waitlist.expireOffer(entry.id, nowIso());
        await seatService.offerFreedSeats([entry.tierId]);
        throw new DomainError('OFFER_EXPIRED', 'This offer has run out');
      }

      const tier = await repository.tiers.get(entry.tierId);
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        const booking = {
          id: newId(), reference: newReference(), userId: actor.id, tierId: tier.id, quantity: 1, amountCents: tier.priceCents,
          status: 'pending', createdAt: nowIso(), expiresAt: seatService.holdExpiry(),
        };
        let saved;
        try {
          saved = await repository.waitlist.acceptOffer(entry.id, booking, nowIso());
        } catch (error) {
          if (error.code === 'DUPLICATE_REFERENCE') continue;
          throw error;
        }
        if (saved) return bookingService.getBooking(actor, saved.reference);
        const latest = await repository.waitlist.get(entry.id); // someone (or the job) changed it first
        throw latest.status === 'expired' ? new DomainError('OFFER_EXPIRED', 'This offer has run out') : new DomainError('INVALID_STATE', `This waitlist entry is ${latest.status}`);
      }
      throw new Error('Could not accept the offer, please try again');
    },

    async leave(actor, id) {
      requireActor(actor);
      const entry = await getOwnEntry(actor, id);
      const left = await repository.waitlist.leave(entry.id);
      if (!left) throw new DomainError('INVALID_STATE', `This waitlist entry is already ${(await repository.waitlist.get(entry.id)).status}`);
      if (left.releasedSeat) await seatService.offerFreedSeats([entry.tierId]);
      return view(left.entry);
    },
  };
}

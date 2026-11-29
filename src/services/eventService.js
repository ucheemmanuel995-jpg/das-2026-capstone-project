// Event business operations. Rules live in src/domain/ and are reused here;
// this layer loads data through the repository, applies a rule, and saves the result.
// It knows nothing about HTTP. Who may do what is decided here (role and ownership), not in the routes.

import { DomainError } from '../domain/errors.js';
import { addTier, createEvent, listEventSummaries, publishEvent, seatsLeft, unpublishEvent } from '../domain/inventory.js';
import { searchEvents } from '../domain/eventSearch.js';
import { loadStore } from './domainStore.js';
import { requireActor, requireBody, requireId, requireRole } from './validation.js';

const SEARCH_FIELDS = ['q', 'city', 'from', 'to', 'maxPriceCents', 'onlyAvailable', 'sortBy'];
const ACTIVE_BOOKING = new Set(['pending', 'paid', 'checked_in']);

// Query-string values are always text. Turn them into the typed criteria the domain expects.
function parseSearchQuery(query = {}) {
  const unknown = Object.keys(query).filter((field) => !SEARCH_FIELDS.includes(field));
  if (unknown.length > 0) {
    throw new DomainError('VALIDATION', `Unknown query parameter(s): ${unknown.join(', ')}`);
  }
  for (const [field, value] of Object.entries(query)) {
    if (typeof value !== 'string') throw new DomainError('VALIDATION', `${field} may be given only once`);
  }
  const given = (field) => (query[field] === undefined || query[field] === '' ? undefined : query[field]);

  const criteria = { q: given('q'), city: given('city'), from: given('from'), to: given('to') };

  const maxPrice = given('maxPriceCents');
  if (maxPrice !== undefined) {
    if (!/^\d{1,15}$/.test(maxPrice)) {
      throw new DomainError('VALIDATION', 'maxPriceCents must be a whole number of cents');
    }
    criteria.maxPriceCents = Number(maxPrice);
  }

  const onlyAvailable = given('onlyAvailable');
  if (onlyAvailable !== undefined) {
    if (onlyAvailable !== 'true' && onlyAvailable !== 'false') {
      throw new DomainError('VALIDATION', 'onlyAvailable must be true or false');
    }
    criteria.onlyAvailable = onlyAvailable === 'true';
  }

  return { criteria, sortBy: given('sortBy') ?? 'date' };
}

const tierView = (tier) => ({ ...tier, seatsLeft: seatsLeft(tier) });

// Attendees need the tier ids to book, so attach a short tier list to each summary.
function withTiers(summaries, tiers) {
  const tiersByEvent = Map.groupBy(tiers, (tier) => tier.eventId);
  return summaries.map((summary) => ({
    ...summary,
    tiers: (tiersByEvent.get(summary.id) ?? []).map(({ id, name, priceCents, capacity, sold }) => ({
      id, name, priceCents, capacity, seatsLeft: capacity - sold,
    })),
  }));
}

export function createEventService(repository) {
  async function getOwnedEvent(actor, eventId) {
    const event = await repository.events.get(requireId(eventId, 'Event id'));
    if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
    if (event.organizerId !== actor.id) {
      throw new DomainError('FORBIDDEN', 'Only the organizer of this event can do that');
    }
    return event;
  }

  return {
    async createEvent(actor, input) {
      requireRole(actor, 'organizer');
      const fields = requireBody(input, ['title', 'city', 'venue', 'startsAt']);
      const event = createEvent(loadStore(), { ...fields, organizerId: actor.id });
      return repository.events.create(event);
    },

    async addTier(actor, eventId, input) {
      requireRole(actor, 'organizer');
      const event = await getOwnedEvent(actor, eventId);
      const fields = requireBody(input, ['name', 'priceCents', 'capacity']);
      const store = loadStore({ events: [event] });
      const tier = addTier(store, event.id, fields);
      await repository.tiers.create(tier);
      await repository.events.update(store.events.get(event.id)); // now lists the new tier id
      return tierView(tier);
    },

    async publishEvent(actor, eventId) {
      requireRole(actor, 'organizer');
      const event = await getOwnedEvent(actor, eventId);
      const store = loadStore({ events: [event] });
      return repository.events.update(publishEvent(store, event.id));
    },

    // PROPOSED rule (S04 criteria were never supplied, see docs/s04-proposed-criteria.md):
    // an event with live bookings cannot be taken off the list, because those people would be stranded.
    async unpublishEvent(actor, eventId) {
      requireRole(actor, 'organizer');
      const event = await getOwnedEvent(actor, eventId);
      if (event.status === 'draft') return event; // already unpublished: nothing to do
      const tierIds = new Set(event.tierIds);
      const live = await repository.bookings.list((booking) => tierIds.has(booking.tierId) && ACTIVE_BOOKING.has(booking.status));
      if (live.length > 0) {
        throw new DomainError('INVALID_STATE', 'This event has bookings, so it cannot be unpublished');
      }
      const store = loadStore({ events: [event] });
      return repository.events.update(unpublishEvent(store, event.id));
    },

    // Public list: published events only, filtered then sorted by the shared domain functions.
    async listEvents(query) {
      const { criteria, sortBy } = parseSearchQuery(query);
      const [events, tiers] = await Promise.all([repository.events.list(), repository.tiers.list()]);
      const summaries = listEventSummaries(loadStore({ events, tiers }), { publishedOnly: true });
      return withTiers(searchEvents(summaries, criteria, sortBy), tiers);
    },

    // One event. A draft is only visible to the organizer who owns it (everyone else gets NOT_FOUND).
    async getEvent(viewer, eventId) {
      const event = await repository.events.get(requireId(eventId, 'Event id'));
      if (!event || (event.status !== 'published' && event.organizerId !== viewer?.id)) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }
      const tiers = await repository.tiers.listByEvent(event.id);
      const summaries = listEventSummaries(loadStore({ events: [event], tiers }), { publishedOnly: false });
      return withTiers(summaries, tiers)[0];
    },

    // The organizer's own events, drafts included, for the dashboard.
    async listMyEvents(actor) {
      requireRole(actor, 'organizer');
      const events = await repository.events.list((event) => event.organizerId === actor.id);
      const ids = new Set(events.map((event) => event.id));
      const tiers = await repository.tiers.list((tier) => ids.has(tier.eventId));
      const summaries = listEventSummaries(loadStore({ events, tiers }), { publishedOnly: false });
      return withTiers(summaries, tiers);
    },
  };
}

# S04: proposed acceptance criteria (needs approval)

**Gap:** `docs/build-2.md` says the S04 criteria are "written by you, in pairs, during the Build 2 class", but the section is still empty. No S04 criteria have been supplied, so nothing below is treated as a requirement yet.

What the code and tests cover today is only what the Build 1–4 instructions state explicitly:

- publishing an event that has no tiers is rejected with `INVALID_STATE`;
- a draft event is hidden from the public list; a published one is shown;
- only the event's organizer can publish it (a decision added in Build 4, see `docs/ai-log.md`).

**Unpublishing is not implemented**, because the story title mentions it but no instruction or criterion describes it.

## Proposed criteria (please approve or change)

1. **Given** a draft event with at least one tier
   **When** the organizer publishes it
   **Then** it becomes `published` and appears in the public list.
2. **Given** a draft event with no tiers
   **When** the organizer publishes it
   **Then** the request is rejected with `INVALID_STATE` and the event stays a draft.
3. **Given** a published event
   **When** the organizer unpublishes it
   **Then** it goes back to `draft` and disappears from the public list.

## Questions to settle first

- Can an event be unpublished once it has bookings? If yes, what happens to those bookings? (Probably "no" until Build 8 handles refunds.)
- Is publishing an already published event an error, or does it succeed quietly (idempotent)? Today it succeeds quietly.
- If unpublishing is approved: a new domain function `unpublishEvent`, `POST /api/events/:id/unpublish`, and tests are all still to be written.

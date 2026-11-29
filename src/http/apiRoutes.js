// REST routes. A route does three things only: find out who is asking, call ONE service
// method, and shape the response. No business rules here (roles and ownership are checked in the services).
// Errors are thrown as DomainError by the services; app.js turns them into the JSON error shape.

export function registerApiRoutes(router, { eventService, bookingService, waitlistService, checkinService, guards, limitCheckin = () => {} }) {
  const { requireUser, optionalUser } = guards;

  router.post('/api/events', async ({ request, body }) => ({
    status: 201,
    body: { event: await eventService.createEvent(await requireUser(request), body) },
  }));

  router.post('/api/events/:id/tiers', async ({ request, params, body }) => ({
    status: 201,
    body: { tier: await eventService.addTier(await requireUser(request), params.id, body) },
  }));

  router.post('/api/events/:id/publish', async ({ request, params }) => ({
    status: 200,
    body: { event: await eventService.publishEvent(await requireUser(request), params.id) },
  }));

  router.post('/api/events/:id/unpublish', async ({ request, params }) => ({
    status: 200,
    body: { event: await eventService.unpublishEvent(await requireUser(request), params.id) },
  }));

  router.get('/api/events', async ({ query }) => ({
    status: 200,
    body: { events: await eventService.listEvents(query) },
  }));

  // The organizer's own events (drafts too). Registered as /api/my/... so it can never clash with /api/events/:id.
  router.get('/api/my/events', async ({ request }) => ({
    status: 200,
    body: { events: await eventService.listMyEvents(await requireUser(request)) },
  }));

  router.get('/api/events/:id', async ({ request, params }) => ({
    status: 200,
    body: { event: await eventService.getEvent(await optionalUser(request), params.id) },
  }));

  router.post('/api/bookings', async ({ request, body }) => ({
    status: 201,
    body: { booking: await bookingService.bookTickets(await requireUser(request), body) },
  }));

  router.get('/api/bookings', async ({ request }) => ({
    status: 200,
    body: { bookings: await bookingService.listMyBookings(await requireUser(request)) },
  }));

  router.get('/api/bookings/:reference', async ({ request, params }) => ({
    status: 200,
    body: { booking: await bookingService.getBooking(await requireUser(request), params.reference) },
  }));

  router.post('/api/bookings/:reference/pay', async ({ request, params, body }) => ({
    status: 200,
    body: { booking: await bookingService.payBooking(await requireUser(request), params.reference, body) },
  }));

  router.post('/api/bookings/:reference/cancel', async ({ request, params }) => ({
    status: 200,
    body: { booking: await bookingService.cancelBooking(await requireUser(request), params.reference) },
  }));

  // What a cancel would refund, so the page can show it BEFORE the person confirms.
  router.get('/api/bookings/:reference/refund', async ({ request, params }) => ({
    status: 200,
    body: { refund: await bookingService.previewRefund(await requireUser(request), params.reference) },
  }));

  router.post('/api/waitlist', async ({ request, body }) => ({
    status: 201,
    body: { entry: await waitlistService.join(await requireUser(request), body) },
  }));

  router.get('/api/waitlist', async ({ request }) => ({
    status: 200,
    body: { entries: await waitlistService.listMine(await requireUser(request)) },
  }));

  router.post('/api/waitlist/:id/accept', async ({ request, params }) => ({
    status: 200,
    body: { booking: await waitlistService.accept(await requireUser(request), params.id) },
  }));

  router.post('/api/waitlist/:id/leave', async ({ request, params }) => ({
    status: 200,
    body: { entry: await waitlistService.leave(await requireUser(request), params.id) },
  }));

  // Staff only (the service checks the role). Rate limited, because scanning is a way to guess codes.
  router.post('/api/checkin', async ({ request, body }) => {
    limitCheckin(request);
    return { status: 200, body: await checkinService.checkIn(await requireUser(request), body) };
  });

  return router;
}

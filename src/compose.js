// The one place where the layers are wired together: repository -> services -> routes -> server.
// Everything below this file receives what it needs as an argument, which is what lets tests
// (and Build 5's SQLite repository) swap parts without touching the services.

import { createAppServer } from './http/app.js';
import { registerApiRoutes } from './http/apiRoutes.js';
import { registerAuthRoutes } from './http/authRoutes.js';
import { createGuards } from './http/guards.js';
import { Router } from './http/router.js';
import { createCheckinService } from './services/checkinService.js';
import { createMaintenance } from './jobs/maintenance.js';
import { systemClock } from './lib/clock.js';
import { clientKey, createRateLimiter } from './lib/rateLimit.js';
import * as mockPaymentGateway from './lib/mockPaymentGateway.js';
import { createMemoryRepository } from './repositories/memory.js';
import { createAuthService } from './services/authService.js';
import { createBookingService } from './services/bookingService.js';
import { createEventService } from './services/eventService.js';
import { createSeatService } from './services/seatService.js';
import { createWaitlistService } from './services/waitlistService.js';

// The services, wired together but with no HTTP in front. Scripts and tests that only need the rules use this.
// `auth` is optional here (it carries the login-token secret); `clock` is what every time rule asks for "now".
export function createServices({
  repository = createMemoryRepository(),
  paymentGateway = mockPaymentGateway,
  auth,
  clock = systemClock,
  holdSeconds,
  offerSeconds,
  ticketSecret,
} = {}) {
  if (ticketSecret && auth?.secret && ticketSecret === auth.secret) {
    throw new Error('TICKET_SECRET must be different from AUTH_SECRET');
  }
  const authService = auth ? createAuthService(repository, { clock, ...auth }) : undefined;
  const eventService = createEventService(repository);
  const seatService = createSeatService(repository, { clock, holdSeconds, offerSeconds });
  const bookingService = createBookingService(repository, paymentGateway, { clock, seatService, ticketSecret });
  const waitlistService = createWaitlistService(repository, { clock, seatService, bookingService });
  const maintenance = createMaintenance(seatService, repository);
  const checkinService = ticketSecret ? createCheckinService(repository, { ticketSecret, clock }) : undefined;
  return { repository, clock, authService, eventService, bookingService, waitlistService, seatService, checkinService, maintenance };
}

// `auth` carries the secret (required, from the environment in production) and test-friendly options.
export function createApplication({ publicDirectory, rateLimits = {}, trustProxy = false, ...options } = {}) {
  if (!options.auth?.secret) throw new Error('createApplication needs auth.secret (the login-token signing secret)');
  if (!options.ticketSecret) throw new Error('createApplication needs ticketSecret (the ticket-code signing secret)');
  const services = createServices(options);
  const { authService, eventService, bookingService, waitlistService, checkinService } = services;
  const clock = services.clock;
  // Attempts per IP: logging in / signing up (password guessing) and scanning (code guessing).
  const limits = {
    auth: createRateLimiter({ limit: 20, windowMs: 60_000, clock, ...rateLimits.auth }),
    checkin: createRateLimiter({ limit: 120, windowMs: 60_000, clock, ...rateLimits.checkin }),
  };
  const limit = (limiter) => (request) => limiter.hit(clientKey(request, { trustProxy }));
  const guards = createGuards(authService);
  const router = new Router();
  registerAuthRoutes(router, { authService, guards, limit: limit(limits.auth) });
  registerApiRoutes(router, { eventService, bookingService, waitlistService, checkinService, guards, limitCheckin: limit(limits.checkin) });
  const server = createAppServer({ router, ...(publicDirectory && { publicDirectory }) });
  return { server, ...services };
}

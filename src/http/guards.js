// Turning an HTTP request into "who is asking". These live in the routes layer because they read headers.
// Services still check roles and ownership themselves; a guard only fails early.

import { DomainError } from '../domain/errors.js';
import { requireRole } from '../services/validation.js';

export { requireRole };

function bearerToken(request) {
  const header = request.headers.authorization;
  if (header === undefined) return null;
  const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(header);
  if (!match) throw new DomainError('UNAUTHENTICATED', 'Send the token as "Authorization: Bearer <token>"');
  return match[1];
}

export function createGuards(authService) {
  return {
    // Must be logged in: returns { id, role } or throws UNAUTHENTICATED.
    async requireUser(request) {
      const token = bearerToken(request);
      if (token === null) throw new DomainError('UNAUTHENTICATED', 'Please log in');
      return authService.authenticate(token);
    },

    // Logged in or not: returns { id, role } or null. A BAD token is still an error, never "anonymous".
    async optionalUser(request) {
      const token = bearerToken(request);
      return token === null ? null : authService.authenticate(token);
    },
  };
}

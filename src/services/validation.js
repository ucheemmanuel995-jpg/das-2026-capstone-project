// Input checks shared by the services. Pure functions that throw DomainError.
// Routes pass raw input in; nothing reaches a domain rule or the repository unchecked.

import { DomainError } from '../domain/errors.js';

export const ROLES = Object.freeze(['attendee', 'organizer', 'staff']);
const REFERENCE_PATTERN = /^[A-Za-z0-9]{1,32}$/;

// An "actor" is the logged-in person making the request: { id, role }. The HTTP layer builds it from a
// verified token and a database lookup, so services can trust it but still check what it is allowed to do.
export function requireActor(actor) {
  if (!actor || typeof actor.id !== 'string' || actor.id === '' || !ROLES.includes(actor.role)) {
    throw new DomainError('UNAUTHENTICATED', 'Please log in');
  }
  return actor;
}

// The server decides what a role may do; hiding a button in the page is only a convenience.
export function requireRole(actor, ...allowed) {
  requireActor(actor);
  if (!allowed.includes(actor.role)) {
    throw new DomainError('FORBIDDEN', `This needs the ${allowed.join(' or ')} role`);
  }
  return actor;
}

// The body must be a JSON object with no fields we do not know about.
// Unknown fields are rejected (not ignored) so typos and things like card numbers are noticed.
export function requireBody(body, allowedFields, { optional = false } = {}) {
  if (body === undefined && optional) return {};
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new DomainError('VALIDATION', 'Request body must be a JSON object (content-type: application/json)');
  }
  const unknown = Object.keys(body).filter((field) => !allowedFields.includes(field));
  if (unknown.length > 0) {
    throw new DomainError('VALIDATION', `Unknown field(s): ${unknown.join(', ')}`);
  }
  return body;
}

export function requireId(value, field) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 100) {
    throw new DomainError('VALIDATION', `${field} must be a non-empty string`);
  }
  return value;
}

// References are read out loud, so be forgiving about case and stray spaces.
export function normalizeReference(value) {
  if (typeof value !== 'string' || !REFERENCE_PATTERN.test(value.trim())) {
    throw new DomainError('VALIDATION', 'Booking reference must be letters and digits only');
  }
  return value.trim().toUpperCase();
}

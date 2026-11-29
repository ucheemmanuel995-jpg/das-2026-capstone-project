// Sign up, log in, and turn a token back into "who is this". Knows nothing about HTTP.
//
// Rules: the password is only ever hashed (src/lib/password.js) and never stored, logged or returned.
// A wrong password and an unknown email give the SAME error and take about the same time, so nobody
// can use the login form to find out which emails have accounts.

import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { assertSecret, signToken, verifyToken } from '../lib/token.js';
import { ROLES, requireBody } from './validation.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128; // hashing a huge "password" would be a cheap way to slow the server down

export const publicUser = ({ id, email, name, role }) => ({ id, email, name, role });

export function createAuthService(repository, { secret, clock = { now: () => new Date() }, tokenTtlSeconds = 8 * 3600, passwordCost, allowStaffSignup = false } = {}) {
  assertSecret(secret, 'login-token secret');
  const now = () => clock.now().getTime();
  const hashOptions = passwordCost ? { cost: passwordCost } : {};

  // A real hash of a password nobody has, used to spend the same time when the email is unknown.
  const decoyHash = hashPassword('decoy-password-for-timing', hashOptions);

  const issue = (user) => signToken({ sub: user.id, role: user.role }, { secret, ttlSeconds: tokenTtlSeconds, now });

  return {
    async signup(input) {
      const { email, password, role = 'attendee', name } = requireBody(input, ['email', 'password', 'role', 'name']);

      if (typeof email !== 'string' || email.length > 254 || !EMAIL_PATTERN.test(email.trim())) {
        throw new DomainError('VALIDATION', 'Enter a valid email address');
      }
      if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
        throw new DomainError('VALIDATION', `The password must be ${MIN_PASSWORD} to ${MAX_PASSWORD} characters`);
      }
      if (!ROLES.includes(role)) throw new DomainError('VALIDATION', `role must be one of: ${ROLES.join(', ')}`);
      // Staff can scan tickets at the door, so anyone being able to sign up as staff would defeat the point.
      // Off unless the operator turns it on (ALLOW_STAFF_SIGNUP=true); `npm run seed` creates a staff user.
      if (role === 'staff' && !allowStaffSignup) {
        throw new DomainError('FORBIDDEN', 'Staff accounts cannot be created by signing up');
      }
      if (name !== undefined && (typeof name !== 'string' || name.trim() === '' || name.length > 100)) {
        throw new DomainError('VALIDATION', 'name must be 1 to 100 characters');
      }

      const normalizedEmail = email.trim().toLowerCase();
      if (await repository.users.getByEmail(normalizedEmail)) {
        throw new DomainError('EMAIL_TAKEN', 'That email is already registered');
      }
      let user;
      try {
        user = await repository.users.create({
          id: newId(),
          email: normalizedEmail,
          name: name?.trim(),
          role,
          passwordHash: await hashPassword(password, hashOptions),
          createdAt: new Date(now()).toISOString(),
        });
      } catch (error) {
        // Two signups with the same email at the same moment: the database's UNIQUE rule decides.
        if (error.code === 'DUPLICATE_EMAIL') throw new DomainError('EMAIL_TAKEN', 'That email is already registered');
        throw error;
      }
      return { user: publicUser(user), token: issue(user) };
    },

    async login(input) {
      const { email, password } = requireBody(input, ['email', 'password']);
      const invalid = () => new DomainError('INVALID_CREDENTIALS', 'Wrong email or password');
      if (typeof email !== 'string' || typeof password !== 'string' || password.length > MAX_PASSWORD) throw invalid();

      const user = await repository.users.getByEmail(email.trim().toLowerCase());
      const ok = await verifyPassword(password, user?.passwordHash ?? (await decoyHash));
      if (!user || !user.passwordHash || !ok) throw invalid(); // the same error and message for both causes
      return { user: publicUser(user), token: issue(user) };
    },

    // Bearer token -> the current user. The role comes from the DATABASE, not from the token,
    // so a role change (or a deleted account) takes effect immediately.
    async authenticate(token) {
      const claims = verifyToken(token, { secret, now });
      const user = await repository.users.get(claims.sub);
      if (!user) throw new DomainError('UNAUTHENTICATED', 'Please log in again');
      return { id: user.id, role: user.role, email: user.email };
    },

    async me(actor) {
      const user = await repository.users.get(actor.id);
      if (!user) throw new DomainError('UNAUTHENTICATED', 'Please log in again');
      return publicUser(user);
    },
  };
}

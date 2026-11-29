// A fixed-window rate limiter kept in memory: at most `limit` attempts per `windowMs` for each key (an IP).
// It is per process: with several server processes each has its own counts (see docs/security-checklist.md).
// The clock is injected so tests can move time.

import { DomainError } from '../domain/errors.js';
import { systemClock } from './clock.js';

export function createRateLimiter({ limit, windowMs, clock = systemClock, maxKeys = 10_000 }) {
  if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowMs) || windowMs < 1) {
    throw new RangeError('limit and windowMs must be positive whole numbers');
  }
  const buckets = new Map(); // key -> { start, count }

  function prune(now) {
    for (const [key, bucket] of buckets) if (now - bucket.start >= windowMs) buckets.delete(key);
  }

  return {
    // Counts one attempt. Throws RATE_LIMITED (HTTP 429) once the key is over the limit.
    hit(key) {
      const now = clock.now().getTime();
      if (buckets.size >= maxKeys) prune(now); // memory is bounded even under a flood of different IPs
      let bucket = buckets.get(key);
      if (!bucket || now - bucket.start >= windowMs) {
        bucket = { start: now, count: 0 };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      if (bucket.count > limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000));
        throw new DomainError('RATE_LIMITED', 'Too many attempts. Please wait and try again.', { retryAfterSeconds });
      }
    },
    size: () => buckets.size,
  };
}

// Who is asking? The socket address. X-Forwarded-For is only believed when the operator says there is a
// trusted proxy in front (TRUST_PROXY=true), otherwise anyone could pick their own "IP" and dodge the limit.
export function clientKey(request, { trustProxy = false } = {}) {
  if (trustProxy) {
    const forwarded = request.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim() !== '') return forwarded.split(',').at(-1).trim();
  }
  return request.socket?.remoteAddress ?? 'unknown';
}

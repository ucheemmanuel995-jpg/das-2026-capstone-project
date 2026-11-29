// The code never calls `new Date()` for business decisions: it asks a clock. In production that is the real
// time; in tests it is a clock the test moves by hand, so "7 days before" and "the hold ran out" are exact.

export const systemClock = Object.freeze({ now: () => new Date() });

// A clock that only moves when told to. `now()` returns a new Date each time, so nobody can change it.
export function createFakeClock(start = '2026-12-01T10:00:00.000Z') {
  let time = new Date(start).getTime();
  if (Number.isNaN(time)) throw new TypeError('createFakeClock needs a valid start time');
  return {
    now: () => new Date(time),
    set(value) {
      time = new Date(value).getTime();
    },
    advance(milliseconds) {
      time += milliseconds;
    },
  };
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

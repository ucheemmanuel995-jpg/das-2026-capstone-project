# Security checklist

What we protect, how, and where the check lives. "Test" names the file that fails if the protection is removed
(each one was removed on purpose once to prove that).

## Secrets

| Rule | How | Test |
|---|---|---|
| No secret in Git | `.env` is in `.gitignore`; `.env.example` has no values; no default secret exists in `src/` | `git grep -n "secret" -- src` shows only names, never values |
| Login tokens and ticket codes use **different** secrets | `createServices` throws if they are equal | `test/build9.test.js` ("must differ") |
| Weak secrets refused | both secrets must be 32+ characters | `test/authLib.test.js`, `test/build9.test.js` |
| Production will not start without them | `src/server.js` throws when `NODE_ENV=production` and a secret is missing; in development a random one is made at startup | manual: `NODE_ENV=production node src/server.js` |

## Passwords and login (Build 7)

| Rule | How | Test |
|---|---|---|
| Passwords are never stored | scrypt with a random salt per password, constant-time compare (`src/lib/password.js`) | `test/authLib.test.js`, `test/auth.api.test.js` |
| Login does not reveal which emails exist | same error and message for "no such email" and "wrong password"; a decoy hash keeps the time similar | `test/auth.api.test.js` |
| Tokens cannot be forged or extended | HS256 only (`alg: none` refused), expiry checked, every failure is the same `UNAUTHENTICATED` | `test/authLib.test.js` |
| Roles come from the database, not the token or the request | `authService.authenticate` reads the user row | `test/auth.api.test.js` ("role ... read from the database") |
| Nobody can sign up as staff | refused unless the operator sets `ALLOW_STAFF_SIGNUP=true` | `test/auth.api.test.js` |

## Access control

| Rule | How | Test |
|---|---|---|
| Only organizers create events; only the owner changes one | `requireRole` and ownership checks in `eventService` | `test/auth.api.test.js` |
| A booking can be read, paid, cancelled only by its owner | `getOwnBooking` (answers `FORBIDDEN`) | `test/auth.api.test.js`, `test/api*.test.js` |
| Only staff can check people in | `checkinService` | `test/build9.test.js` |
| The server decides, not the page | hiding links in the browser is a convenience; every route re-checks | all of the above go through the real HTTP server |

## Tickets and check-in (Build 9)

| Rule | How | Test |
|---|---|---|
| A QR code cannot be forged or edited | HMAC-SHA256 over the payload, compared in constant time (`src/lib/ticketToken.js`) | `test/build9.test.js` |
| A QR code leaks nothing about the person | payload is only `{r: reference, iat}` | `test/build9.test.js` ("holds only the reference") |
| A refund or cancellation kills the code at once | the signature only proves *we* made it; the booking's **current status** decides at scan time | `test/build9.test.js` |
| A code works once, even with two scanners at the same moment | `UPDATE ... WHERE status = 'paid'` is one atomic statement | `test/build9.test.js` (10 simultaneous scans, both repositories) |
| Staff see no personal data | the scan answer has reference, quantity, tier and event title only | `test/build9.test.js` |

## The web server

| Rule | How | Test |
|---|---|---|
| Only our own scripts and styles run | `Content-Security-Policy` with no `unsafe-inline` and no inline script, handler or style in any page | `test/build9.test.js`, plus a real-browser run with no CSP violations |
| User text is never run as HTML | pages build elements with `textContent` (no `innerHTML`) | browser test: a title of `<img onerror=...>` is shown as text |
| No MIME sniffing, no framing, no referrer leaks | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` | `test/build9.test.js` |
| API answers are not cached | `Cache-Control: no-store` | `test/build9.test.js` |
| Guessing is slowed down | per-IP limits on login/signup and check-in (`429` + `Retry-After`) | `test/build9.test.js` |
| A client cannot pick its own IP | `X-Forwarded-For` is ignored unless `TRUST_PROXY=true` | `test/build9.test.js` |
| Errors never show internals | one JSON shape; unexpected errors become `INTERNAL_ERROR` with no stack | `test/auth.api.test.js`, `test/api*.test.js` |
| SQL injection | every query uses `?` placeholders | `test/schema.test.js` |
| Path traversal in static files | resolved path must stay inside `public/` | `test/httpApp.test.js` |

## Known limits (honest list)

- **HTTPS and HSTS** are not handled by this server. Run it behind something that terminates TLS, and set `Strict-Transport-Security` there.
- **Rate limits are per process and in memory.** With several server processes each has its own counts; a restart clears them.
- **The login token is kept in `sessionStorage`** so it ends with the tab. Any script on our own origin could read it, which is why the CSP matters. A `HttpOnly` cookie would be safer but needs CSRF protection; that was out of scope.
- **Mock payments only.** No real card data is ever received (the gateway rejects unknown fields such as `cardNumber`).
- **A failed refund after a cancel** is logged and the booking has `refundCents` but no `refundId`; there is no retry job yet.
- **Any staff member can scan at any event.** There is no per-event assignment of staff.
- **Tickets issued with a temporary (development) secret stop working when the server restarts.** Set `TICKET_SECRET`.

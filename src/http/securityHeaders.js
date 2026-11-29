// Headers added to EVERY response (pages, files and API).
//
// Content-Security-Policy: the browser only runs scripts and styles that come from our own origin, and
// refuses inline ones. So even if some text from a user were ever put into a page unescaped, it could
// not run. (The pages also never use innerHTML; this is the second wall.)
//
// Not set here on purpose: Strict-Transport-Security. It only means something over HTTPS, which is the
// job of whatever sits in front of this server in production (see docs/security-checklist.md).

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS = Object.freeze({
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()', // the check-in page may use the camera
});

export function applySecurityHeaders(response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
}

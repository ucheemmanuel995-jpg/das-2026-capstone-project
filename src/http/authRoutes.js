// Sign up, log in, who am I. Thin: pick inputs, call ONE service method, shape the response.

export function registerAuthRoutes(router, { authService, guards, limit = () => {} }) {
  // Every attempt counts toward the per-IP limit, successful or not (RATE_LIMITED, HTTP 429).
  router.post('/api/auth/signup', async ({ request, body }) => {
    limit(request);
    return { status: 201, body: await authService.signup(body) };
  });
  router.post('/api/auth/login', async ({ request, body }) => {
    limit(request);
    return { status: 200, body: await authService.login(body) };
  });
  router.get('/api/auth/me', async ({ request }) => {
    const actor = await guards.requireUser(request);
    return { status: 200, body: { user: await authService.me(actor) } };
  });
  return router;
}

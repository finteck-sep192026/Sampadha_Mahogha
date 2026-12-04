// Which web addresses may call the server functions from a browser.
//
// Every function used to answer any website ("*"). Now the answer names the caller's address only
// when it is the portal (ALLOWED_ORIGINS: a comma-separated list, default the live portal) or a
// developer's own machine (http://localhost or http://127.0.0.1, any port). Any other website gets
// the portal's address back, so its browser refuses to hand the answer to that site's script.
// This is a browser rule, not the access check: each function still checks who is calling.
const PORTAL = 'https://racrm.fintecindia.com';
const allowed = (Deno.env.get('ALLOWED_ORIGINS') ?? Deno.env.get('ALLOWED_ORIGIN') ?? PORTAL)
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter((s) => s && s !== '*');
if (!allowed.length) allowed.push(PORTAL);
// A copy of the portal at another address (staging) names itself in PORTAL_URL.
try {
  const own = new URL(Deno.env.get('PORTAL_URL') ?? '').origin;
  if (!allowed.includes(own)) allowed.push(own);
} catch {
  // PORTAL_URL not set: the list above stands.
}
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

export function allowedOrigin(req: Request) {
  const origin = req.headers.get('Origin') ?? '';
  return allowed.includes(origin) || LOCAL.test(origin) ? origin : allowed[0];
}

// Wraps a function's handler: any answer that carries the CORS header gets the right address.
// Redirects and other answers without the header pass through unchanged.
export function withCors(handler: (req: Request) => Response | Promise<Response>) {
  return async (req: Request) => {
    const res = await handler(req);
    if (!res.headers.has('Access-Control-Allow-Origin')) return res;
    const headers = new Headers(res.headers);
    headers.set('Access-Control-Allow-Origin', allowedOrigin(req));
    headers.append('Vary', 'Origin');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  };
}

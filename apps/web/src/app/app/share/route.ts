/**
 * The target of "Share into DashLamp". The service worker (public/sw.js) answers that request on
 * the device, so shared text does not reach the server. This only covers a browser whose worker is
 * not running yet: it opens New session and drops whatever was sent.
 */
function toNewSession(): Response {
  return new Response(null, { status: 303, headers: { location: '/app/new' } });
}

export const GET = toNewSession;
export const POST = toNewSession;

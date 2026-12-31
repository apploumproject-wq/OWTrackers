interface Env {
  API_WORKER?: {
    fetch(request: Request): Promise<Response>;
  };
}

/**
 * Same-origin API bridge for Cloudflare Pages.
 *
 * Configure a Pages Service Binding named API_WORKER that targets the
 * dedicated OWTrackers API Worker. Passing the original request preserves
 * the browser Origin and HttpOnly session cookie; the upstream response
 * preserves Set-Cookie and other security headers.
 */
export async function onRequest({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  if (!env.API_WORKER || typeof env.API_WORKER.fetch !== "function") {
    return new Response(JSON.stringify({ error: "api_worker_unavailable" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  return env.API_WORKER.fetch(request);
}

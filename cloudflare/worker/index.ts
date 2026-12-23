interface D1DatabaseLike {
  prepare(query: string): {
    first<T = Record<string, unknown>>(): Promise<T | null>;
  };
}

export interface Env {
  DB: D1DatabaseLike;
  APP_ORIGIN?: string;
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return json({ ok: true, service: 'owtrackers-api' });
    }

    if (request.method === 'GET' && url.pathname === '/api/ready') {
      try {
        await env.DB.prepare('SELECT 1 AS ready').first();
        return json({ ok: true, database: 'connected' });
      } catch {
        return json({ ok: false, database: 'unavailable' }, 503);
      }
    }

    return json({ error: 'not_found' }, 404);
  },
};

import assert from "node:assert/strict";
import test from "node:test";
import { onRequest } from "../functions/api/[[path]]";

test("Pages API proxy forwards the original same-origin request to the bound Worker", async () => {
  let forwarded: Request | null = null;
  const request = new Request("https://owtrackers.example/api/auth/login", {
    method: "POST",
    headers: {
      origin: "https://owtrackers.example",
      cookie: "__Host-owtrackers_session=opaque",
      "content-type": "application/json",
    },
    body: JSON.stringify({ identifier: "admin", password: "secret" }),
  });
  const response = await onRequest({
    request,
    env: {
      API_WORKER: {
        async fetch(input: Request) {
          forwarded = input;
          return new Response(JSON.stringify({ user: { id: "admin" } }), {
            status: 200,
            headers: { "set-cookie": "__Host-owtrackers_session=new; HttpOnly; Secure; SameSite=Lax; Path=/" },
          });
        },
      },
    },
  });
  assert.equal(response.status, 200);
  assert.equal(forwarded?.url, request.url);
  assert.equal(forwarded?.headers.get("origin"), "https://owtrackers.example");
  assert.equal(forwarded?.headers.get("cookie"), "__Host-owtrackers_session=opaque");
  assert.match(response.headers.get("set-cookie") ?? "", /HttpOnly/);
});

test("Pages API proxy fails closed when the service binding is missing", async () => {
  const response = await onRequest({
    request: new Request("https://owtrackers.example/api/health"),
    env: {},
  });
  assert.equal(response.status, 503);
  const body = await response.json() as { error: string };
  assert.equal(body.error, "api_worker_unavailable");
});

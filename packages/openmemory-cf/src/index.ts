import { withCors, error, json } from "./http";
import { OpenMemoryObject } from "./object";
import type { Env } from "./types";

export { OpenMemoryObject };

function authorized(request: Request, env: Env): boolean {
  if (!env.OM_API_KEY) return true;
  const apiKey = request.headers.get("x-api-key");
  const auth = request.headers.get("authorization") || "";
  return apiKey === env.OM_API_KEY || auth === `Bearer ${env.OM_API_KEY}`;
}

async function getRouteUser(request: Request): Promise<string> {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get("user_id");
  if (fromQuery) return fromQuery;
  if (request.method === "GET" || request.method === "HEAD") return "anonymous";
  try {
    const body = (await request.clone().json()) as {
      user_id?: string;
      filters?: { user_id?: string };
    };
    return body.user_id || body.filters?.user_id || "anonymous";
  } catch {
    return "anonymous";
  }
}

function requestWithHeader(request: Request, key: string, value: string): Request {
  const headers = new Headers(request.headers);
  headers.set(key, value);
  return new Request(request, { headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }
    if (!authorized(request, env)) return withCors(error("unauthorized", 401));

    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return withCors(json({ ok: true, service: "openmemory-cf" }));
    }

    const userId = await getRouteUser(request);
    const id = env.OPENMEMORY_OBJECT.idFromName(userId);
    const stub = env.OPENMEMORY_OBJECT.get(id);
    const response = await stub.fetch(requestWithHeader(request, "x-openmemory-object-key", userId));
    return withCors(response);
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    const id = env.OPENMEMORY_OBJECT.idFromName("anonymous");
    const stub = env.OPENMEMORY_OBJECT.get(id);
    await stub.fetch(
      new Request("https://openmemory-cf.internal/maintenance/run", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openmemory-object-key": "anonymous"
        },
        body: JSON.stringify({ user_id: "anonymous" })
      })
    );
  }
};

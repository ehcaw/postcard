/** Code shared by the app and content Workers. */

export type HealthBody = {
  ok: true;
  service: "app" | "content";
};

/** Returns a JSON response with the given status. */
export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export * from "./security";
export * from "./proto-token";
export * from "./ids";
export * from "./names";
export * from "./limits";
export * from "./paths";
export * from "./storage";
export * from "./token";

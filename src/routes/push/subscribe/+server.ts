import { env } from "cloudflare:workers";
import {
  parseSubscription,
  subscriptionKey,
  MAX_ENDPOINT_LENGTH,
} from "#lib/push-store.js";
import type { RequestHandler } from "./$types";

const notConfigured = () =>
  Response.json(
    { error: "push notifications are not configured" },
    { status: 503 },
  );

export const POST: RequestHandler = async ({ request }) => {
  const kv = env.PUSH_SUBS;
  if (!kv) return notConfigured();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid JSON body" }, { status: 400 });
  }
  const record = parseSubscription(body);
  if (!record)
    return Response.json({ error: "invalid subscription" }, { status: 400 });

  // Idempotent: re-subscribing from the same browser overwrites its record.
  await kv.put(await subscriptionKey(record.endpoint), JSON.stringify(record));
  return new Response(null, { status: 204 });
};

export const DELETE: RequestHandler = async ({ request }) => {
  const kv = env.PUSH_SUBS;
  if (!kv) return notConfigured();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid JSON body" }, { status: 400 });
  }
  const endpoint =
    typeof body === "object" && body !== null && "endpoint" in body
      ? body.endpoint
      : undefined;
  if (typeof endpoint !== "string" || endpoint.length > MAX_ENDPOINT_LENGTH) {
    return Response.json({ error: "invalid subscription" }, { status: 400 });
  }
  await kv.delete(await subscriptionKey(endpoint));
  return new Response(null, { status: 204 });
};

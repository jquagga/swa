import { env } from "cloudflare:workers";
import type { RequestHandler } from "./$types";

// Public application server key the browser needs for pushManager.subscribe.
// 503 when the deployment has not configured VAPID_PUBLIC_KEY, so the UI can
// hide the subscribe control instead of failing on click.
export const GET: RequestHandler = () => {
  const publicKey = env.VAPID_PUBLIC_KEY;
  if (!publicKey) {
    return Response.json(
      { error: "push notifications are not configured" },
      { status: 503 },
    );
  }
  return Response.json(
    { publicKey },
    { headers: { "cache-control": "no-store" } },
  );
};

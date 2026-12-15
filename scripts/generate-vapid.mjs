#!/usr/bin/env node
// Generates a VAPID (RFC 8292) P-256 keypair for Web Push and prints where
// each piece goes. The public key is not secret; the private JWK is.

function toBase64Url(bytes) {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const pair = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign"],
);
const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
const publicKey = toBase64Url(
  await crypto.subtle.exportKey("raw", pair.publicKey),
);

console.log(`# 1. Public key — goes in BOTH wrangler.jsonc files under "vars":
#    wrangler.jsonc          → vars.VAPID_PUBLIC_KEY
#    (push-cron/wrangler.jsonc does not need it)
VAPID_PUBLIC_KEY=${publicKey}

# 2. Private JWK — secret, ONLY the cron worker:
#    pnpm exec wrangler secret put VAPID_PRIVATE_JWK -c push-cron/wrangler.jsonc
VAPID_PRIVATE_JWK=${JSON.stringify(jwk)}

# 3. Contact (not a secret), cron worker only — use your own email:
#    pnpm exec wrangler secret put VAPID_SUBJECT -c push-cron/wrangler.jsonc
#    value: mailto:you@example.com

# 4. KV namespace — paste the printed id into BOTH wrangler.jsonc files:
#    pnpm exec wrangler kv namespace create PUSH_SUBS
`);

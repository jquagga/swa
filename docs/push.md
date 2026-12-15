# Web Push — severe weather notifications

Subscribers get NWS warnings/watches as browser notifications even when Simple
Weather is closed. **US-only** (NWS alerts; the Open-Meteo workflow has no
alert source). Browser notifications require HTTPS and are unsupported on
iOS Safari unless the app is installed to the Home Screen.

## Architecture

```
Browser (PushSubscription)
  │ POST/DELETE /push/subscribe          ← SvelteKit worker routes
  ▼
KV namespace PUSH_SUBS                    ← sub:<sha256(endpoint)> records
  ▲                                       ← state:<tile> seen alert ids
  │ list/read/prune
swa-push-cron worker (*/5 * * * *)        ← fetches NWS per ~1.1 km tile,
  │                                         diffs ids, encrypts (RFC 8291)
  ▼
Push service (FCM/Mozilla/Apple) → service worker showNotification()
```

Two Workers because `@sveltejs/adapter-cloudflare@9` cannot register a
`scheduled` handler in the SvelteKit worker. The cron Worker
(`push-cron/`) shares the KV namespace and the crypto/diff code in
`src/lib/push-*.ts`.

## One-time setup

1. Create the KV namespace and paste the id into **both**
   `wrangler.jsonc` and `push-cron/wrangler.jsonc`:
   ```sh
   pnpm exec wrangler kv namespace create PUSH_SUBS
   ```
2. Generate VAPID keys (prints exact placement for every value):
   ```sh
   node scripts/generate-vapid.mjs
   ```
   - `VAPID_PUBLIC_KEY` → `vars` in the app `wrangler.jsonc` (not secret).
   - `VAPID_PRIVATE_JWK` → secret on the cron worker only:
     `pnpm exec wrangler secret put VAPID_PRIVATE_JWK -c push-cron/wrangler.jsonc`
   - `VAPID_SUBJECT` → secret on the cron worker: `mailto:you@example.com`.
3. Deploy both:
   ```sh
   pnpm deploy
   pnpm exec wrangler deploy -c push-cron/wrangler.jsonc
   ```

Without step 1–2 the UI hides itself (`/push/vapid-key` answers 503), so the
app works unchanged on deployments without push.

## Local development

- `wrangler dev` (main app): KV is emulated locally; the subscribe routes
  work with any non-empty `VAPID_PUBLIC_KEY` in `vars`.
- Test the cron cycle manually:
  ```sh
  pnpm exec wrangler dev -c push-cron/wrangler.jsonc --test-scheduled
  curl "http://localhost:8787/__scheduled?cron=*%2F5+*+*+*+*"
  ```
  For local cron secrets use `push-cron/.dev.vars` (gitignored) with
  `VAPID_PRIVATE_JWK` and `VAPID_SUBJECT`.

## Design notes

- **Payloads**: `{title, body, url, tag}` (tag = NWS alert id; updates replace
  the visible notification). Encryption is RFC 8291 `aes128gcm`, covered by
  the RFC's own known-answer vector plus an `http_ece` round-trip test.
- **Severity floor**: only `Extreme`/`Severe`/`Moderate` alerts push
  (`isNotifiable`); quieter alerts are still marked seen so they never
  surprise-push later. Max 10 alerts per tile per cycle.
- **Pruning**: endpoints answering 404/410 are deleted. Subscriptions list is
  capped at 1000/cycle (raise by paging `kv.list` if you ever need more).
- **Location is the subscribe-time tile**: a device subscribed at A, later
  opened at B, still gets A's alerts until the user re-subscribes at B (the
  endpoint record is overwritten on re-subscribe).
- **Rate/abuse**: endpoints are public write-only records; worst case is a
  forged subscription that gets pruned on first send. No PII beyond the
  endpoint URL and a coarse tile.

## Testing

`src/lib/push-*.test.ts` covers the crypto KAT + reference round-trip, alert
diffing, the full cron cycle (KV/fetch doubles, 404-pruning, NWS failure
safety) and the subscribe route validation. `pnpm test`.

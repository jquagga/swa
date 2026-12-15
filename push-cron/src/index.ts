// Companion Worker: adapter-cloudflare cannot host a `scheduled` handler in
// the SvelteKit worker, so this tiny separate Worker owns the cron trigger.
// It shares the app's KV namespace and the push library under src/lib/.
// Deploy: `pnpm exec wrangler deploy -c push-cron/wrangler.jsonc`
// Test locally: `pnpm exec wrangler dev -c push-cron/wrangler.jsonc --test-scheduled`
// then `curl "http://localhost:8787/__scheduled?cron=*%2F5+*+*+*+*"`.

import { runPushCycle, type PushEnv } from "../../src/lib/push-cycle.js";

// Minimal structural types so this file needs no Workers type package.
interface ScheduledControllerLike {
  scheduledTime: number;
  cron: string;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  async scheduled(
    _controller: ScheduledControllerLike,
    env: PushEnv,
    ctx: ExecutionContextLike,
  ): Promise<void> {
    ctx.waitUntil(
      runPushCycle(env).then((stats) => {
        console.log(JSON.stringify({ pushCycle: stats }));
      }),
    );
  },
};

<script lang="ts">
  // Severe-weather browser notifications (see docs/push.md). English-only like
  // the rest of the NWS workflow. The whole block stays hidden when the
  // browser lacks Push/Notification support or the deployment has not
  // configured VAPID_PUBLIC_KEY (the key endpoint answers 503 then).
  let { lat, lon }: { lat: number; lon: number } = $props();

  type PushStatus =
    | "loading"
    | "unsupported"
    | "unconfigured"
    | "ready"
    | "subscribed"
    | "blocked"
    | "error";

  let status = $state<PushStatus>("loading");
  let busy = $state(false);
  let errorDetail = $state<string | null>(null);
  let subscription: PushSubscription | null = $state(null);
  let vapidKey = "";

  function describePushError(err: unknown): string {
    if (err instanceof DOMException || err instanceof Error) {
      if (err.name === "AbortError") {
        return `Your browser's push service rejected the registration (${err.message}). Common causes: Brave with "Use Google services for push messaging" disabled, a private/incognito window, or a firewall/blocker blocking the browser push service.`;
      }
      if (err.name === "NotAllowedError") {
        return `Notification permission was denied by the browser or OS (${err.message}).`;
      }
      return err.message ? `${err.name}: ${err.message}` : err.name;
    }
    return "Unexpected error while registering notifications.";
  }

  async function init(): Promise<void> {
    errorDetail = null;
    if (!(
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window
    )) {
      status = "unsupported";
      return;
    }
    try {
      const res = await fetch("/push/vapid-key");
      if (!res.ok) {
        status = "unconfigured";
        return;
      }
      const data: unknown = await res.json();
      const publicKey =
        typeof data === "object" && data !== null && "publicKey" in data
          ? data.publicKey
          : undefined;
      if (typeof publicKey !== "string" || !publicKey) {
        status = "unconfigured";
        return;
      }
      vapidKey = publicKey;
    } catch {
      status = "unconfigured";
      return;
    }
    try {
      const registration = await waitForServiceWorker(8000);
      if (!registration?.pushManager) {
        status = "unsupported";
        return;
      }
      subscription = await registration.pushManager.getSubscription();
      if (Notification.permission === "denied") {
        status = "blocked";
        return;
      }
      status = subscription ? "subscribed" : "ready";
    } catch (e) {
      console.error("Push initialization failed:", e);
      errorDetail = describePushError(e);
      status = "error";
    }
  }

  async function waitForServiceWorker(
    timeoutMs: number,
  ): Promise<ServiceWorkerRegistration | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  $effect(() => {
    void init();
  });

  function base64UrlToBuffer(base64Url: string): ArrayBuffer {
    const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(
      base64.length + ((4 - (base64.length % 4)) % 4),
      "=",
    );
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer as ArrayBuffer;
  }

  async function subscribe(): Promise<void> {
    busy = true;
    errorDetail = null;
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        status = permission === "denied" ? "blocked" : "ready";
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToBuffer(vapidKey),
      });
      const json = sub.toJSON();
      const res = await fetch("/push/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: sub.endpoint,
          keys: {
            p256dh: json.keys?.p256dh ?? "",
            auth: json.keys?.auth ?? "",
          },
          latitude: lat,
          longitude: lon,
        }),
      });
      if (!res.ok) {
        // Keep browser PushManager state in sync with KV: if saving failed,
        // don't leave a local subscription that makes reload look "On".
        await sub.unsubscribe().catch(() => {});
        let detail = `HTTP ${res.status}`;
        try {
          const body = (await res.json()) as { error?: unknown };
          if (typeof body.error === "string" && body.error) {
            detail = `${detail} (${body.error})`;
          }
        } catch {
          // non-JSON error response (e.g. proxy/WAF page)
        }
        throw new Error(`Server rejected subscription: ${detail}`);
      }
      subscription = sub;
      status = "subscribed";
    } catch (e) {
      console.error("Push subscription failed:", e);
      errorDetail = describePushError(e);
      status = "error";
    } finally {
      busy = false;
    }
  }

  async function unsubscribe(): Promise<void> {
    const sub = subscription;
    if (!sub) return;
    busy = true;
    try {
      await sub.unsubscribe();
      await fetch("/push/subscribe", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
      subscription = null;
      status = "ready";
    } catch (e) {
      console.error("Push unsubscribe failed:", e);
      errorDetail = describePushError(e);
      status = "error";
    } finally {
      busy = false;
    }
  }
</script>

{#if status === "ready" || status === "subscribed" || status === "blocked" || status === "error"}
  <section
    class="card my-4 text-sm"
    aria-labelledby="alert-notify-heading"
    data-testid="alert-subscribe"
  >
    <h2 id="alert-notify-heading" class="mt-0 text-base">
      Severe weather notifications
    </h2>
    {#if status === "subscribed"}
      <p class="meta">
        On — this browser gets NWS warnings and watches for {lat.toFixed(
          4,
        )},{lon.toFixed(4)}, even when Simple Weather is closed.
      </p>
      <button class="btn mt-1" onclick={unsubscribe} disabled={busy}>
        {busy ? "Turning off…" : "Turn off"}
      </button>
    {:else if status === "blocked"}
      <p class="meta">
        Notifications are blocked in your browser settings — allow them for this
        site to get alerts.
      </p>
    {:else if status === "error"}
      <p class="err" role="alert">
        Couldn't set up notifications.
        {#if errorDetail}
          {errorDetail}
        {:else}
          Check your connection and try again.
        {/if}
      </p>
      <button class="btn mt-1" onclick={init}>Try again</button>
    {:else}
      <p class="meta">
        Get browser notifications for NWS warnings and watches at this location,
        even when Simple Weather is closed.
      </p>
      <button class="btn mt-1" onclick={subscribe} disabled={busy}>
        {busy ? "Enabling…" : "Get severe weather alerts"}
      </button>
    {/if}
  </section>
{/if}

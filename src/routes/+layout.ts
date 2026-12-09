// The app is fully client-rendered: server-rendering any route would emit
// English HTML while hooks.server.ts stamps `lang` from the locale cookie.
// Owning the opt-out here covers every route; pages that need a prerendered
// shell (`/` and `/offline`) keep their own `prerender = true`.
export const ssr = false;

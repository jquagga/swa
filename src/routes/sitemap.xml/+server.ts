import type { RequestHandler } from "./$types";

export const prerender = true;

const BASE = "https://www.partlycloudy.org";
const ROUTES = ["/", "/global"] as const;

export const GET: RequestHandler = () => {
  const urls = ROUTES.map(
    (path) => `  <url><loc>${BASE}${path}</loc></url>`,
  ).join("\n");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
  return new Response(xml, {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
};

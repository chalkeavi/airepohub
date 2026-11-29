import type { NextConfig } from "next";

const EXPIRE = 30 * 86400;

const nextConfig: NextConfig = {
  cacheComponents: true,
  // Repo count and "Recently added" refresh every 10 minutes so writer runs show up quickly;
  // everything else keeps the built-in "hours" profile (about an hour).
  // `expire` is 30 days everywhere (decision #43). With the presets' 1-day expire, every page
  // prerendered at deploy time crashed on Cloudflare (error 1101) once a day passed without a
  // deploy (2026-11-29 outage): re-rendering an expired entry hangs the Worker. Within `expire` a
  // stale page is served at once and refreshed in the background, so `revalidate` still sets how
  // fresh pages are. `hours` and `days` keep their preset stale/revalidate, only expire changes.
  cacheLife: {
    catalogCount: { stale: 300, revalidate: 600, expire: EXPIRE },
    hours: { stale: 300, revalidate: 3600, expire: EXPIRE },
    days: { stale: 300, revalidate: 86400, expire: EXPIRE },
  },
  partialPrefetching: true,
  // Next's image optimizer isn't available on Cloudflare Workers without extra setup (decision #13).
  images: { unoptimized: true },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

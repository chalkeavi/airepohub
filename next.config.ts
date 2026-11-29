import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Cache Components is off (decision #44): on Cloudflare Workers its runtime rendering hangs
  // (Next warns about the Workers setTimeout), so cached pages never refreshed and crashed once
  // expired (outage 2026-11-29). Pages use classic ISR instead: `revalidate` in the root layout
  // and on the homepage, data through unstable_cache in src/lib/data.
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

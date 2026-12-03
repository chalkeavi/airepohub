// Run after `opennextjs-cloudflare build` (decision #45). Copies the HTML that Next prerendered at build
// time for pages whose content only changes with a deploy into the Workers static assets, so Cloudflare
// serves them without invoking the Worker at all (no CPU, no request quota). `/disclaimer` is served
// from `disclaimer.html` (Workers' default `auto-trailing-slash` HTML handling).
//
// Only pages without database content qualify. Their header and footer (category links, search
// suggestions) are as of the deploy, like any static file. Client-side navigation to them gets HTML
// instead of an RSC payload, so Next falls back to a normal page load (works, just not a soft nav).
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export const STATIC_PAGES = ["about", "contact", "disclaimer", "privacy", "terms"];

const prerendered = ".next/server/app";
const assets = ".open-next/assets";

if (!existsSync(assets)) {
  console.error(`export-static-pages: ${assets} not found; run opennextjs-cloudflare build first.`);
  process.exit(1);
}
const missing = [];
for (const page of STATIC_PAGES) {
  const from = join(prerendered, `${page}.html`);
  if (!existsSync(from)) {
    missing.push(page);
    continue;
  }
  copyFileSync(from, join(assets, `${page}.html`));
}
if (missing.length) {
  // Not fatal: those pages are still served by the Worker (and its edge cache).
  console.warn(`export-static-pages: not prerendered, left to the Worker: ${missing.join(", ")}`);
}
console.log(`export-static-pages: ${STATIC_PAGES.length - missing.length} pages exported as static assets.`);

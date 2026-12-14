// Run after `opennextjs-cloudflare build` (decisions #45, #47). Copies the HTML that Next prerendered at build
// time for pages whose content only changes with a deploy into the Workers static assets, so Cloudflare
// serves them without invoking the Worker at all (no CPU, no request quota). `/disclaimer` is served
// from `disclaimer.html` (Workers' default `auto-trailing-slash` HTML handling).
//
// Only pages without database content qualify. Their header and footer (category links, search
// suggestions) are as of the deploy, like any static file. Client-side navigation to them gets HTML
// instead of an RSC payload, so Next falls back to a normal page load (works, just not a soft nav).
//
// Decision #47: rendering any page on the Worker costs 60+ ms of CPU, far over the free plan's 10 ms,
// so most first visits failed with Cloudflare error 1102. The homepage, category pages and every repo
// page are therefore exported too, as of the deploy; the daily job triggers a fresh deploy (Deploy Hook)
// so their data stays at most a day old. Unknown or newly published slugs still reach the Worker.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export const STATIC_PAGES = ["about", "agents", "contact", "disclaimer", "privacy", "terms", "index", "categories"];
/** Directories whose prerendered pages (`<slug>.html`) are all exported. */
export const STATIC_DIRS = ["repo", "categories"];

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
let dirPages = 0;
for (const dir of STATIC_DIRS) {
  const from = join(prerendered, dir);
  if (!existsSync(from)) continue;
  mkdirSync(join(assets, dir), { recursive: true });
  for (const file of readdirSync(from)) {
    if (!file.endsWith(".html")) continue;
    copyFileSync(join(from, file), join(assets, dir, file));
    dirPages++;
  }
}
// The deploy uploads .open-next/cache to R2 under a new build id each time (old ones stay). Exported repo
// pages are served from the static assets, so their R2 copies (~2.3 GB) and the per-slug data cache
// (~100 MB, 14k objects) would only fill the free 10 GB of R2 storage with every daily deploy. Drop them;
// the Worker refetches data for the few pages it still renders.
const cacheRoot = ".open-next/cache";
let pruned = 0;
if (existsSync(cacheRoot)) {
  const fetchCache = join(cacheRoot, "__fetch");
  if (existsSync(fetchCache)) {
    rmSync(fetchCache, { recursive: true, force: true });
  }
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".cache") && /[\\/]\$[\\/]repo$/.test(dir)) {
        rmSync(path);
        pruned++;
      }
    }
  };
  walk(cacheRoot);
}
console.log(`export-static-pages: removed ${pruned} exported repo pages and the data cache from the R2 upload.`);
if (missing.length) {
  // Not fatal: those pages are still served by the Worker (and its edge cache).
  console.warn(`export-static-pages: not prerendered, left to the Worker: ${missing.join(", ")}`);
}
console.log(`export-static-pages: ${STATIC_PAGES.length - missing.length + dirPages} pages exported as static assets.`);

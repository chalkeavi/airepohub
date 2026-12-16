# Progress

**Current milestone:** 6 — Cloudflare deploy (config PR open, not deployed). Milestone 5 (admin) not started.
**Last updated:** 2026-12-15

## Done (implemented and checked)
- Milestone 1 (PR #1): docs and memory, schema, homepage, product page, categories, search, about, legal
  placeholders, light/dark, responsive. Sample data: 24 real repos (GitHub metadata 2026-11-24), full guide for OpenSEO.
- Milestone 2:
  - Supabase project `airepohub` (ref `ugykphnasjjtmzeygwoq`). Both migrations and the seed are applied.
  - Security advisor: 0 findings. Performance advisor: only "unused index" info (expected on a new DB).
  - Verified as anonymous: drafts are hidden, unpublished rows are hidden, `rpc/is_admin` is not exposed.
  - Site reads Supabase via `src/lib/data/supabase.ts` (sample fallback when env vars are missing).
  - Checks: lint, typecheck, 28 tests (incl. seed applied twice in PGlite), production build against the
    live DB; homepage, OpenSEO page, category page and search checked against live data.

- Milestone 3 (SEO): per-page titles/descriptions (≤60/≤160 chars, `seo_metadata` overrides), canonicals,
  JSON-LD (SoftwareSourceCode, BreadcrumbList, ItemList, WebSite/SearchAction; HowTo only for verified guides),
  `sitemap.xml` (published only), `robots.txt`, share images per repo and site-wide, real 404/301 via `src/proxy.ts`.
  Checked: 40 tests, build, and live responses (unknown slug → 404, `/repo/OpenSEO` → 301, sitemap 41 URLs).

- Milestone 4 (automation, GitHub Actions): daily `snapshot` → `rank` → `discover` jobs with run logging,
  weekly/monthly boards and Trending read from snapshots, "Stats as of" from the data. 13 job tests with an
  in-memory store. Dry run against real GitHub search + Supabase: 10 queries, 50 candidates queued (none written).
  Not yet run for real: needs the `SUPABASE_SERVICE_ROLE_KEY` secret and the workflow on `main`.

- Milestones 3 and 4 merged (PRs #3, #4). Daily jobs ran for real: snapshot 24 repos, rank 53 rows, discover 50 queued.
- Milestone 6 (in progress): OpenNext/wrangler config, deploy env guard. Local Worker build and static pages
  checked (see docs/deployment.md). Not deployed: needs the owner's Cloudflare setup and go-ahead.

- 2026-11-25: Bulk import (decision #30) and full guides (decision #35): 100 guides written from READMEs, checked by
  `checkGuide`, published by the `publish-guides` job; a published guide makes the page indexable.

- 2026-11-26: Homepage "Featured" section removed (owner: looked like promotion) and pages re-render after new data
  (PRs #16, #17). 200-repo expansion: 8 batches of new AI repos, each with a summary and a full guide from its README
  at a pinned SHA (PRs #18 and the batch 2–8 PR). Excluded by decision #34/#37 rules: see decision #37.
- 2026-11-26: Local writer (`pnpm writer`, decision #38, `docs/local-writer.md`): any LLM (Claude API or
  OpenAI-compatible/local) writes full pages for new repos and stores them in Supabase directly; skips repos
  already in the system; rejects pages whose commands, numbers or links aren't in the README. Unit-tested with
  fake GitHub and model; a dry run here reached real GitHub search and the DB, but the sandbox blocks GitHub's
  per-repo API, so no real model run has been done yet. The site itself needed no change (it already reads the DB).
- 2026-11-27: Owner's first writer runs (OpenRouter model) published herdr, cherry-studio and system_prompts_leaks.
  Search-as-you-type only knew the embedded top-150 list, cached for hours, so new repos needed Enter; added
  `/api/suggest` (whole catalog, cached per query) used when the embedded list has fewer than 6 matches. Writer now
  pre-filters editorial exclusions (#34/#37: leaked prompts, free-model proxies, deepfakes...) and the prompt lists them.
- 2026-11-28: Redesign (decision #41): forest-green "field guide" look replaces violet/Geist. New tokens, fonts
  (Fraunces, Schibsted Grotesk, JetBrains Mono), radii, flat surfaces, editorial hero, leaderboard and terminal styling,
  share-image colors. No data or layout features changed. Checked light/dark at 1440px and phone width, contrast.
- 2026-11-28: Fixed Worker crash (Cloudflare 1101) on any request carrying a Cookie header: @opennextjs/aws 4.2.0
  default-imports `cookie`, which resolved to 1.x (no default export). Pinned OpenNext's cookie to 0.7.2 in
  pnpm-workspace.yaml; regression test tests/worker-cookie.test.ts. Exposed when Bot Fight Mode set `__cf_bm`.
- 2026-11-28: Writer writes several repos at once (decision #42, `WRITER_CONCURRENCY` / `--concurrency`, default 3):
  owner's 300-page run did 163 in 6+ hours one at a time. Search stays one query at a time; limit never overshot.
  Unit-tested with fake GitHub and model (parallelism, limit, single search, rate-limit stop). Not yet timed on a real model.

- 2026-11-29: Outage fix (decision #43): prerendered pages returned Cloudflare 1101 after 24h without a deploy. Cache
  expire raised to 30 days. Root cause inside OpenNext (why an expired entry hangs) not fixed; watch that pages refresh.
- 2026-11-29: Real fix (decision #44): Cache Components off, classic ISR. Pages refresh in the background without deploys
  (checked in a local Worker against the live DB with 60s timings: STALE → refreshed → HIT on home, about, repo pages).
- 2026-12-03: CPU limit fix (decision #45): edge cache in front of Next (Cache API, manual stale-while-revalidate),
  legal/about pages as static assets, SEO-tool crawlers blocked in robots.txt. Checked: 12 unit tests (hits, stale
  refresh once, failed refresh keeps stale, no cookies/private/5xx stored, 404/301 TTLs, HEAD, version key), full
  OpenNext build, local Worker (MISS → HIT on home, repo, category, share image, robots; legal pages served as assets
  without the Worker). Background refresh through the service binding can only be checked live.
- 2026-12-05: Supabase egress cut (decision #46): proxy looks up one slug instead of loading every slug; related repos
  use a light candidate query. Estimated ~285 → ~60 MB/day of response bodies. Checked: 4 new route tests, 108 total,
  full Cloudflare build against the live DB (related repos identical to the live site on ollama, open-webui, langchain,
  agent-reach), local Worker: 200/301/404 for repo and category slugs. Supabase's own egress meter isn't visible to us.
- 2026-12-09: Outage fix (decision #47): most repo pages failed with Cloudflare 1102 (render CPU ~60–140 ms vs the
  free 10 ms). All 3,496 repo pages, home and category pages are now static assets built at deploy; the daily job
  redeploys through a Deploy Hook (needs the `CLOUDFLARE_DEPLOY_HOOK_URL` secret). Checked: lint, typecheck, 108 tests,
  full Cloudflare build against the live DB (3,622 pages in 112 s, 3,513 exported, R2 upload cut from 2.4 GB to 21 MB),
  local Worker: repo/home/category pages served as assets, 404/301/sitemap/search still via the Worker, client
  navigation home → repo → category works.
- 2026-12-09: Added OpenJarvis, open-higgsfield and Recordly (prewritten pages, `write` job on the thread branch;
  VoiceStudio was already live). The `write` job now also calls the Deploy Hook so hand-picked repos go live the same day.
- 2026-12-14: MCP server for AI agents (decision #48): `POST https://airepohub.dev/mcp`, 6 read-only tools, how-to page
  `/agents` (footer link, sitemap). Checked: 15 unit tests (both protocol eras, header checks, cache hit by normalized args,
  rate limit, DB failure → tool error, published-only filters), every tool against the live DB, the real Worker locally
  (`wrangler dev`: initialize, 202 notification, tools/list, tools/call MISS→HIT, GET 405, browser 302 → /agents) and the
  official MCP TypeScript SDK client (negotiated 2025-11-25, list + call + error). Not yet checked: real clients (Claude,
  Cursor) against production, and CPU per call on the free plan (expected ~1–2 ms; no Next.js code runs).

- 2026-12-15 discovery rework (decision #49): the daily discover job read only the top 50 most-starred results
  of 10 topic searches, almost all already on the site, so it queued ~1 repo/day and never saw repos without
  GitHub topics. Now 34 searches with deeper pages, a topic-free scan of new popular repos and description
  keywords; queue cap 100/day. Dry run in Actions (2026-12-15): 100 new repos queued from ~640 eligible.
- 2026-12-15 builds (decision #50): only the production deploy (Workers Builds on main) prerenders every repo
  page. PR previews and local/sandbox builds prerender the top 100, saving ~18–20k Supabase requests per test
  build. `FULL_PRERENDER=1 pnpm build` forces a full local build.
- 2026-12-16 homepage search fix: the hero section clipped the suggestion list at its bottom border, so only
  ~3 of 6 suggestions showed. Hero now clips only sideways (`overflow-x-clip`); checked at 1440px, 390px, 320px.

## Not done / known gaps
- Discovered repos only go live when the writer runs (`pnpm writer` on the owner's computer, needs an LLM);
  the daily Actions job fills `discovery_queue` but publishes nothing by itself.
- Share images (`/repo/x/opengraph-image`) beyond the top 100 still render on the Worker and can hit the CPU limit.
- Repo pages are ~200 KB of HTML each (embedded search list etc.); worth trimming.
- R2 keeps each deploy's cache under its build id (~21 MB/deploy now); add an R2 lifecycle rule to expire old objects.
- Weekly board and Trending appear ~7 days after the first real job run; monthly after ~30 days.
- Rank movement (`previous_rank`) is stored but not shown in the leaderboard UI yet.
- The sandbox proxy blocks `GET /repositories/{id}`, so the snapshot job was only unit-tested here; it runs in Actions.
- Builds now fetch from Supabase; a build fails if Supabase is unreachable. In the cloud sandbox run builds
  with `NODE_USE_ENV_PROXY=1` (Node fetch ignores HTTPS_PROXY otherwise).
- `NEXT_PUBLIC_SITE_URL` must be set to the real domain at deploy (defaults to localhost). Owner hasn't chosen a domain yet.
- Proxy + `next/og` on Cloudflare Workers not yet tested (Milestone 6).
- Collections pages moved to Milestone 5.
- Full guides exist for the top 100 published repos by stars (data/guides/, PRs #12, #13). All are "Based on official
  documentation" (commands from each README at a pinned commit), none executed by us. tesseract and openai-cookbook
  were skipped (README has no install steps). The ~imported basic pages without a guide stay noindex.
- No admin accounts yet (`admin_users` empty); content edits need the dashboard or service role until M5.
- Legal pages are placeholders. Cloudflare build: M6.

## Blockers / needs from owner
- Merge the Cloudflare config PR; create the R2 bucket `airepohub-opennext-cache`; connect the repo in Workers Builds
  with the settings in docs/deployment.md; say "deploy" to authorize.
- Choose a domain (then update `NEXT_PUBLIC_SITE_URL` and rebuild).
- Admin login doesn't exist yet (Milestone 5); no one can edit content from the site.

## Next recommended step
First deploy to workers.dev, then check search, 404/301 and request-time reads live. Then Milestone 5 (admin).

## Later (ideas, not scheduled)
- `pg_trgm` fuzzy search; Cloudflare Images loader for avatars.

// Edge cache in front of the Next.js (OpenNext) handler on Cloudflare Workers (decision #45).
//
// Why: the Workers Free plan allows 10 ms of CPU per request. Even a page that OpenNext already has
// in its R2 cache costs the full Next request pipeline (proxy, routing, cache read, response), and a
// re-render or an OG image costs far more, so ~4% of requests (mostly crawlers) died with
// "Exceeded CPU". Here a GET first looks in the colo's Cache API and, on a hit, returns before any
// Next.js code runs (about 1 ms of CPU).
//
// The Cache API has no stale-while-revalidate, so it's done by hand: entries are stored for
// fresh + stale seconds with their store time; a stale hit is served at once and refreshed in a
// separate invocation through the WORKER_SELF_REFERENCE service binding, so a slow render never
// counts against the visitor's request.
//
// Pure logic with injected dependencies, so tests/edge-cache.test.ts runs it without workerd.

export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface EdgeCacheDeps {
  cache: CacheLike;
  waitUntil(promise: Promise<unknown>): void;
  /** The OpenNext handler: renders or serves the page. */
  origin(request: Request): Promise<Response>;
  /** Fetches this Worker again in its own invocation (service binding). Absent → no background refresh. */
  refresh?(request: Request): Promise<Response>;
  now?(): number;
  /**
   * Deployed version id. Part of the key: cached HTML names the build's hashed CSS/JS files, which a new
   * deploy removes, so pages cached before a deploy must not be served after it.
   */
  version?: string;
}

export interface CachePolicy {
  /** Seconds the entry is served as fresh. */
  fresh: number;
  /** Seconds after that it's still served while a refresh runs in the background. */
  stale: number;
}

/** Header on the self-request that refreshes a stale entry. */
export const REFRESH_HEADER = "x-edge-refresh";
/** Diagnostic response header: HIT, STALE, MISS, BYPASS or REFRESH. */
export const STATUS_HEADER = "x-edge-cache";
const STORED_AT = "x-edge-stored-at";
const ORIGINAL_CACHE_CONTROL = "x-edge-cache-control";
const ORIGINAL_VARY = "x-edge-vary";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Paths that are never cached here: dynamic APIs, search, admin, and Next internals. */
const BYPASS_PREFIXES = ["/api/", "/admin", "/search", "/_next/", "/__", "/cdn-cgi/"];

/**
 * How long a successful response for this path stays fresh. Matches the ISR intervals (homepage 10 min,
 * other pages 1 h) so the edge never holds data much longer than Next would. Share images change rarely.
 */
export function policyForPath(pathname: string): CachePolicy | null {
  if (BYPASS_PREFIXES.some((p) => pathname === p.replace(/\/$/, "") || pathname.startsWith(p))) return null;
  if (/\/(opengraph|twitter)-image(-[\w-]+)?$/.test(pathname)) return { fresh: DAY, stale: 30 * DAY };
  if (pathname === "/") return { fresh: 10 * MINUTE, stale: 7 * DAY };
  return { fresh: HOUR, stale: 7 * DAY };
}

/** Policy by response status (null → don't store). */
function policyForStatus(status: number, base: CachePolicy): CachePolicy | null {
  if (status === 200) return base;
  if (status === 301 || status === 308) return { fresh: HOUR, stale: DAY };
  // Unknown slugs (crawlers probe a lot of them). Short, so a newly published repo shows within minutes.
  if (status === 404) return { fresh: 5 * MINUTE, stale: 0 };
  return null;
}

const RSC_HEADERS = ["rsc", "next-router-prefetch", "next-router-segment-prefetch"] as const;

/**
 * Cache key: path + `_rsc` only. Pages here ignore query strings (search is bypassed), so tracking
 * parameters can't split or bust the cache. Client-navigation (RSC) requests are keyed by `_rsc`, which
 * Next derives from the router headers and verifies server-side, plus the RSC headers themselves so a
 * crafted request can't store HTML where a navigation payload belongs (or the other way round).
 * Returns null when the request must not use the cache.
 */
export function cacheKey(request: Request, version = ""): Request | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const h = request.headers;
  if (h.has("authorization") || h.has("next-action") || h.has("x-prerender-revalidate")) return null;
  const url = new URL(request.url);
  if (!policyForPath(url.pathname)) return null;
  const rsc = url.searchParams.get("_rsc");
  if (h.has("rsc") && !rsc) return null;
  const key = new URL(url.origin + url.pathname);
  if (rsc) key.searchParams.set("_rsc", rsc);
  const variant = RSC_HEADERS.map((name) => h.get(name) ?? "").join("|");
  if (variant !== "||") key.searchParams.set("__edge_variant", variant);
  if (version) key.searchParams.set("__edge_version", version);
  return new Request(key.toString(), { method: "GET" });
}

function cacheable(response: Response): boolean {
  if (response.headers.has("set-cookie")) return false;
  const cc = (response.headers.get("cache-control") ?? "").toLowerCase();
  // Next marks 404 pages no-store, but they hold nothing per-user here; everything else is respected.
  if (response.status !== 404 && /\b(no-store|private)\b/.test(cc)) return false;
  return true;
}

/** Copy to store: our own TTL for the Cache API, original headers kept aside to restore on the way out. */
function toStored(response: Response, policy: CachePolicy, now: number): Response {
  const stored = new Response(response.body, response);
  const cc = stored.headers.get("cache-control");
  if (cc) stored.headers.set(ORIGINAL_CACHE_CONTROL, cc);
  const vary = stored.headers.get("vary");
  if (vary) stored.headers.set(ORIGINAL_VARY, vary);
  stored.headers.delete("vary"); // the key already carries the variant
  stored.headers.set("cache-control", `public, s-maxage=${policy.fresh + policy.stale}`);
  stored.headers.set(STORED_AT, String(now));
  stored.headers.delete(STATUS_HEADER);
  return stored;
}

/** The response a visitor gets: original headers back, plus the edge status and the entry's age. */
function toClient(response: Response, status: string, method: string, ageSeconds?: number): Response {
  const out = new Response(method === "HEAD" ? null : response.body, response);
  const cc = out.headers.get(ORIGINAL_CACHE_CONTROL);
  if (cc !== null) out.headers.set("cache-control", cc);
  else if (out.headers.has(STORED_AT)) out.headers.delete("cache-control"); // ours, not the page's
  const vary = out.headers.get(ORIGINAL_VARY);
  if (vary !== null) out.headers.set("vary", vary);
  out.headers.delete(ORIGINAL_CACHE_CONTROL);
  out.headers.delete(ORIGINAL_VARY);
  out.headers.delete(STORED_AT);
  out.headers.set(STATUS_HEADER, status);
  if (ageSeconds !== undefined) out.headers.set("x-edge-age", String(ageSeconds));
  return out;
}

/** Stale keys being refreshed by this isolate, so a burst of stale hits starts one refresh, not many. */
const refreshing = new Map<string, number>();
const REFRESH_LOCK_MS = 30_000;

export function resetEdgeCacheState() {
  refreshing.clear();
}

/** Render through OpenNext and store a cacheable result. */
async function renderAndStore(request: Request, key: Request, deps: EdgeCacheDeps, now: number, status: string) {
  const response = await deps.origin(request);
  const base = policyForPath(new URL(request.url).pathname)!;
  const policy = request.method === "GET" ? policyForStatus(response.status, base) : null;
  if (!policy || !cacheable(response)) return toClient(response, "BYPASS", request.method);
  const stored = toStored(response, policy, now);
  deps.waitUntil(deps.cache.put(key, stored.clone()).catch(() => {}));
  return toClient(stored, status, request.method);
}

/**
 * Serve from the edge cache when possible, otherwise from `origin`.
 * `trustedRefresh` is true only for the Worker's own refresh self-request (see worker.ts).
 */
export async function handleWithEdgeCache(request: Request, deps: EdgeCacheDeps, trustedRefresh = false): Promise<Response> {
  const key = cacheKey(request, deps.version);
  if (!key) return deps.origin(request);
  const now = (deps.now ?? Date.now)();

  if (trustedRefresh) return renderAndStore(request, key, deps, now, "REFRESH");

  let hit: Response | undefined;
  try {
    hit = await deps.cache.match(key);
  } catch {
    hit = undefined; // a cache outage must never take pages down
  }
  if (!hit) return renderAndStore(request, key, deps, now, "MISS");

  const storedAt = Number(hit.headers.get(STORED_AT)) || 0;
  const ageSeconds = Math.max(0, Math.floor((now - storedAt) / 1000));
  const policy = policyForStatus(hit.status, policyForPath(new URL(request.url).pathname)!) ?? { fresh: 0, stale: 0 };
  if (ageSeconds < policy.fresh) return toClient(hit, "HIT", request.method, ageSeconds);

  // Stale: serve it now, refresh in the background (never from a refresh request itself → no loops).
  const id = key.url;
  const lockedSince = refreshing.get(id);
  if (deps.refresh && !request.headers.has(REFRESH_HEADER) && !(lockedSince && now - lockedSince < REFRESH_LOCK_MS)) {
    refreshing.set(id, now);
    const headers = new Headers({ [REFRESH_HEADER]: "1" });
    for (const name of RSC_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    // Next checks `_rsc` against these, so the refresh must carry them to get the same payload.
    for (const name of ["next-router-state-tree", "next-url"]) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    const url = new URL(request.url);
    const target = new URL(url.origin + url.pathname);
    const rsc = url.searchParams.get("_rsc");
    if (rsc) target.searchParams.set("_rsc", rsc);
    deps.waitUntil(
      deps
        .refresh(new Request(target.toString(), { method: "GET", headers }))
        .then((r) => r.body?.cancel())
        .catch(() => {})
        .finally(() => refreshing.delete(id)),
    );
  }
  return toClient(hit, "STALE", request.method, ageSeconds);
}

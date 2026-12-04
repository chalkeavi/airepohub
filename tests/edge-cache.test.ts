import { beforeEach, describe, expect, it } from "vitest";
import robots, { BLOCKED_CRAWLERS } from "@/app/robots";
import { cacheKey, handleWithEdgeCache, policyForPath, resetEdgeCacheState, type CacheLike, type EdgeCacheDeps } from "@/worker/edge-cache";

/** In-memory stand-in for caches.default that honours s-maxage like the Cache API. */
function memoryCache(clock: { now: number }): CacheLike & { store: Map<string, { body: ArrayBuffer; init: ResponseInit; expires: number }> } {
  const store = new Map<string, { body: ArrayBuffer; init: ResponseInit; expires: number }>();
  return {
    store,
    async match(req) {
      const e = store.get(req.url);
      if (!e || e.expires <= clock.now) return undefined;
      return new Response(e.body.slice(0), e.init);
    },
    async put(req, res) {
      if (req.method !== "GET") throw new Error("put needs GET");
      const maxAge = Number(/s-maxage=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 0);
      store.set(req.url, {
        body: await res.arrayBuffer(),
        init: { status: res.status, headers: Object.fromEntries(res.headers) },
        expires: clock.now + maxAge * 1000,
      });
    },
  };
}

function setup(render: (req: Request) => Response = () => new Response("<html>v1</html>", { headers: { "cache-control": "s-maxage=600, stale-while-revalidate=31535400", vary: "RSC, Accept-Encoding" } })) {
  const clock = { now: 1_000_000 };
  const cache = memoryCache(clock);
  const pending: Promise<unknown>[] = [];
  const calls = { origin: [] as Request[], refresh: [] as Request[] };
  const deps: EdgeCacheDeps = {
    cache,
    waitUntil: (p) => void pending.push(p),
    origin: async (req) => (calls.origin.push(req), render(req)),
    refresh: async (req) => {
      calls.refresh.push(req);
      return handleWithEdgeCache(req, deps, true);
    },
    now: () => clock.now,
  };
  const settle = async () => {
    while (pending.length) await pending.shift();
  };
  return { clock, cache, deps, calls, settle };
}

const get = (path: string, headers: Record<string, string> = {}) => new Request(`https://airepohub.dev${path}`, { headers });

beforeEach(() => resetEdgeCacheState());

describe("edge cache policy", () => {
  it("caches pages and share images, not APIs, search, admin or Next internals", () => {
    expect(policyForPath("/")).toEqual({ fresh: 600, stale: 7 * 86400 });
    expect(policyForPath("/repo/ollama")?.fresh).toBe(3600);
    expect(policyForPath("/categories/ai-agents")?.fresh).toBe(3600);
    expect(policyForPath("/disclaimer")?.fresh).toBe(3600);
    expect(policyForPath("/repo/ollama/opengraph-image")?.fresh).toBe(86400);
    expect(policyForPath("/opengraph-image")?.fresh).toBe(86400);
    for (const p of ["/api/stats", "/api/suggest", "/search", "/admin", "/admin/x", "/_next/static/a.js", "/__not-found"]) {
      expect(policyForPath(p)).toBeNull();
    }
  });

  it("keys on the path, keeps _rsc and the RSC headers, drops other query params", () => {
    expect(cacheKey(get("/repo/x?utm_source=a&ref=b"))!.url).toBe("https://airepohub.dev/repo/x");
    const rsc = cacheKey(get("/repo/x?_rsc=abc", { rsc: "1", "next-router-prefetch": "1" }))!;
    expect(rsc.url).toContain("_rsc=abc");
    expect(rsc.url).not.toBe(cacheKey(get("/repo/x?_rsc=abc"))!.url);
    // RSC request without _rsc, server actions, ISR revalidation, auth, POST → straight to Next.
    expect(cacheKey(get("/repo/x", { rsc: "1" }))).toBeNull();
    expect(cacheKey(get("/repo/x", { "next-action": "a" }))).toBeNull();
    expect(cacheKey(get("/repo/x", { "x-prerender-revalidate": "id" }))).toBeNull();
    expect(cacheKey(get("/repo/x", { authorization: "Bearer t" }))).toBeNull();
    expect(cacheKey(new Request("https://airepohub.dev/repo/x", { method: "POST" }))).toBeNull();
  });
});

describe("handleWithEdgeCache", () => {
  it("renders once, then serves hits without calling Next", async () => {
    const t = setup();
    const first = await handleWithEdgeCache(get("/repo/x"), t.deps);
    expect(first.headers.get("x-edge-cache")).toBe("MISS");
    expect(await first.text()).toBe("<html>v1</html>");
    await t.settle();
    t.clock.now += 59 * 60 * 1000;
    const hit = await handleWithEdgeCache(get("/repo/x?utm=1"), t.deps);
    expect(hit.headers.get("x-edge-cache")).toBe("HIT");
    expect(await hit.text()).toBe("<html>v1</html>");
    // Visitors get the page's own headers back, not the edge TTL.
    expect(hit.headers.get("cache-control")).toBe("s-maxage=600, stale-while-revalidate=31535400");
    expect(hit.headers.get("vary")).toBe("RSC, Accept-Encoding");
    expect(hit.headers.get("x-edge-stored-at")).toBeNull();
    expect(t.calls.origin).toHaveLength(1);
  });

  it("serves stale at once and refreshes once in the background", async () => {
    let version = 1;
    const t = setup(() => new Response(`v${version}`));
    await handleWithEdgeCache(get("/"), t.deps);
    await t.settle();
    version = 2;
    t.clock.now += 11 * 60 * 1000; // homepage is fresh for 10 minutes
    const [a, b] = await Promise.all([handleWithEdgeCache(get("/"), t.deps), handleWithEdgeCache(get("/"), t.deps)]);
    expect(a.headers.get("x-edge-cache")).toBe("STALE");
    expect(await a.text()).toBe("v1");
    expect(await b.text()).toBe("v1");
    await t.settle();
    expect(t.calls.refresh).toHaveLength(1); // two stale hits, one refresh
    expect(t.calls.refresh[0].headers.get("x-edge-refresh")).toBe("1");
    const after = await handleWithEdgeCache(get("/"), t.deps);
    expect(after.headers.get("x-edge-cache")).toBe("HIT");
    expect(await after.text()).toBe("v2");
  });

  it("keeps serving the stale copy when the refresh fails", async () => {
    let fail = false;
    const t = setup(() => (fail ? new Response("boom", { status: 500 }) : new Response("ok")));
    await handleWithEdgeCache(get("/categories/a"), t.deps);
    await t.settle();
    fail = true;
    t.clock.now += 2 * 3600 * 1000;
    expect(await (await handleWithEdgeCache(get("/categories/a"), t.deps)).text()).toBe("ok");
    await t.settle();
    const again = await handleWithEdgeCache(get("/categories/a"), t.deps);
    expect(again.headers.get("x-edge-cache")).toBe("STALE");
    expect(await again.text()).toBe("ok");
  });

  it("never stores cookies, private or no-store responses, or server errors", async () => {
    for (const res of [
      () => new Response("a", { headers: { "set-cookie": "s=1" } }),
      () => new Response("a", { headers: { "cache-control": "private, no-store" } }),
      () => new Response("a", { status: 500 }),
    ]) {
      const t = setup(res);
      const r = await handleWithEdgeCache(get("/repo/x"), t.deps);
      expect(r.headers.get("x-edge-cache")).toBe("BYPASS");
      await t.settle();
      expect(t.cache.store.size).toBe(0);
    }
  });

  it("caches 404s briefly and redirects longer", async () => {
    const t = setup((req) =>
      req.url.endsWith("/old") ? new Response(null, { status: 301, headers: { location: "/repo/new" } }) : new Response("nf", { status: 404, headers: { "cache-control": "private, no-cache, no-store" } }),
    );
    await handleWithEdgeCache(get("/repo/missing"), t.deps);
    await handleWithEdgeCache(get("/repo/old"), t.deps);
    await t.settle();
    t.clock.now += 4 * 60 * 1000;
    expect((await handleWithEdgeCache(get("/repo/missing"), t.deps)).status).toBe(404);
    expect((await handleWithEdgeCache(get("/repo/old"), t.deps)).headers.get("x-edge-cache")).toBe("HIT");
    t.clock.now += 2 * 60 * 1000; // 404 gone after 5 minutes: a newly published repo shows up
    expect((await handleWithEdgeCache(get("/repo/missing"), t.deps)).headers.get("x-edge-cache")).toBe("MISS");
  });

  it("answers HEAD from the GET entry without a body, and passes bypassed paths through", async () => {
    const t = setup();
    await handleWithEdgeCache(get("/repo/x"), t.deps);
    await t.settle();
    const head = await handleWithEdgeCache(new Request("https://airepohub.dev/repo/x", { method: "HEAD" }), t.deps);
    expect(head.headers.get("x-edge-cache")).toBe("HIT");
    expect(head.body).toBeNull();
    const api = await handleWithEdgeCache(get("/api/stats"), t.deps);
    expect(api.headers.get("x-edge-cache")).toBeNull();
    expect(t.calls.origin).toHaveLength(2);
  });

  it("an untrusted request carrying the refresh header can't trigger a refresh loop", async () => {
    const t = setup();
    await handleWithEdgeCache(get("/repo/x"), t.deps);
    await t.settle();
    t.clock.now += 2 * 3600 * 1000;
    const r = await handleWithEdgeCache(get("/repo/x", { "x-edge-refresh": "1" }), t.deps);
    expect(r.headers.get("x-edge-cache")).toBe("STALE");
    await t.settle();
    expect(t.calls.refresh).toHaveLength(0);
  });

  it("survives a cache outage", async () => {
    const t = setup();
    t.deps.cache.match = async () => {
      throw new Error("cache down");
    };
    expect(await (await handleWithEdgeCache(get("/repo/x"), t.deps)).text()).toBe("<html>v1</html>");
  });
});

describe("robots.txt", () => {
  it("keeps search engines allowed and blocks SEO-tool crawlers", () => {
    const { rules } = robots();
    const list = Array.isArray(rules) ? rules : [rules];
    const all = list.flatMap((r) => (Array.isArray(r.userAgent) ? r.userAgent : [r.userAgent]));
    for (const bot of ["Googlebot", "Bingbot", "OAI-SearchBot"]) expect(all).not.toContain(bot);
    expect(list.find((r) => r.userAgent === "*")?.allow).toBe("/");
    expect(BLOCKED_CRAWLERS).toContain("AhrefsBot");
    expect(list.find((r) => Array.isArray(r.userAgent))?.disallow).toBe("/");
  });
});

describe("deploys", () => {
  it("a new deployed version never sees the previous build's pages", async () => {
    const t = setup();
    await handleWithEdgeCache(get("/repo/x"), { ...t.deps, version: "v1" });
    await t.settle();
    expect((await handleWithEdgeCache(get("/repo/x"), { ...t.deps, version: "v1" })).headers.get("x-edge-cache")).toBe("HIT");
    expect((await handleWithEdgeCache(get("/repo/x"), { ...t.deps, version: "v2" })).headers.get("x-edge-cache")).toBe("MISS");
  });
});

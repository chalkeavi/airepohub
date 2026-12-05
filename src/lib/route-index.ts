// Known public URLs, used by src/proxy.ts to answer unknown slugs with a real 404 status and to
// 301 old repository slugs (repository_aliases) before the page starts streaming.
// Pure decision logic + a small fetcher over Supabase's REST API (publishable key, so RLS
// limits it to published rows). No server-only import: proxy runs outside the page render.

export interface RouteIndex {
  repos: Set<string>;
  categories: Set<string>;
  /** old slug → canonical slug */
  aliases: Map<string, string>;
}

export type RouteDecision = { action: "next" } | { action: "redirect"; location: string } | { action: "not_found" };

export function decideRoute(pathname: string, index: RouteIndex): RouteDecision {
  const match = /^\/(repo|categories)\/([^/]+)\/?$/.exec(pathname);
  if (!match) return { action: "next" };
  const [, section, rawSlug] = match;
  let slug: string;
  try {
    slug = decodeURIComponent(rawSlug);
  } catch {
    return { action: "not_found" };
  }
  const lower = slug.toLowerCase();

  if (section === "categories") {
    if (index.categories.has(slug)) return { action: "next" };
    if (index.categories.has(lower)) return { action: "redirect", location: `/categories/${lower}` };
    return { action: "not_found" };
  }
  if (index.repos.has(slug)) return { action: "next" };
  if (index.repos.has(lower)) return { action: "redirect", location: `/repo/${lower}` };
  const target = index.aliases.get(lower);
  if (target && index.repos.has(target)) return { action: "redirect", location: `/repo/${target}` };
  return { action: "not_found" };
}

const TTL_MS = 5 * 60 * 1000;
const MAX_MEMO = 5000;

type Fetcher = (path: string) => Promise<unknown>;

function supabaseFetcher(): Fetcher | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  return async (path) => {
    const res = await fetch(`${url}/rest/v1/${path}`, { headers: { apikey: key, accept: "application/json" } });
    if (!res.ok) throw new Error(`route index ${path}: ${res.status}`);
    return res.json();
  };
}

// Per-instance memo (5 minutes). Loading every published slug (4 pages of 1,000) per instance was ~70% of
// the project's Supabase egress (decision #46), so only the requested slug is looked up now.
let categoryMemo: { slugs: Set<string>; expires: number } | null = null;
const repoMemo = new Map<string, { repos: string[]; aliases: [string, string][]; expires: number }>();

export function resetRouteIndexMemo() {
  categoryMemo = null;
  repoMemo.clear();
}

const quoted = (values: string[]) => `(${[...new Set(values)].map((v) => `"${v.replace(/["\\]/g, "")}"`).join(",")})`;

/**
 * The part of the route index needed to decide `pathname`: the category list (tiny), or just the
 * requested repo slug, its lowercase form and a matching alias. Null when Supabase isn't configured
 * or unreachable (the proxy then lets the page render; unknown slugs still get noindex).
 */
export async function loadRouteIndexFor(pathname: string, now = Date.now(), fetcher: Fetcher | null = supabaseFetcher()): Promise<RouteIndex | null> {
  const empty: RouteIndex = { repos: new Set(), categories: new Set(), aliases: new Map() };
  const match = /^\/(repo|categories)\/([^/]+)\/?$/.exec(pathname);
  if (!match) return empty;
  if (!fetcher) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(match[2]);
  } catch {
    return empty; // decideRoute answers not_found
  }
  try {
    if (match[1] === "categories") {
      if (!categoryMemo || categoryMemo.expires <= now) {
        const rows = (await fetcher("categories?select=slug")) as { slug: string }[];
        categoryMemo = { slugs: new Set(rows.map((c) => c.slug)), expires: now + TTL_MS };
      }
      return { ...empty, categories: categoryMemo.slugs };
    }
    const lower = slug.toLowerCase();
    let hit = repoMemo.get(slug);
    if (!hit || hit.expires <= now) {
      const candidates = encodeURIComponent(quoted([slug, lower]));
      const repos = ((await fetcher(`repositories?select=slug&status=eq.published&slug=in.${candidates}`)) as { slug: string }[]).map((r) => r.slug);
      let aliases: [string, string][] = [];
      if (repos.length === 0) {
        // RLS hides unpublished repos, so an alias to one comes back with repositories = null.
        const rows = (await fetcher(`repository_aliases?select=alias_slug,repositories(slug)&alias_slug=in.${candidates}`)) as {
          alias_slug: string | null;
          repositories: { slug: string } | null;
        }[];
        aliases = rows.filter((a) => a.alias_slug && a.repositories).map((a) => [a.alias_slug!.toLowerCase(), a.repositories!.slug]);
        repos.push(...aliases.map(([, target]) => target));
      }
      if (repoMemo.size >= MAX_MEMO) repoMemo.clear();
      hit = { repos, aliases, expires: now + TTL_MS };
      repoMemo.set(slug, hit);
    }
    return { ...empty, repos: new Set(hit.repos), aliases: new Map(hit.aliases) };
  } catch {
    return null; // fail open: the page itself still renders not-found with noindex
  }
}

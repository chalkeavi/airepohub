// Read-only catalog queries for the MCP server (decision #48), straight against Supabase's REST API
// (PostgREST) with the publishable key, so Row Level Security returns published rows only.
//
// Why not src/lib/data: that layer runs inside Next.js (unstable_cache, server-only, supabase-js). The MCP
// endpoint answers before any Next.js code runs (a Next render costs 60+ ms of CPU, the free plan allows
// 10 ms), so it uses plain fetch and keeps every select list small (Supabase Free: 5 GB/month egress).
//
// Pure module with an injected fetch, so tests/mcp.test.ts runs it without workerd or a database.

import { activityStatus } from "../../lib/activity";

export interface CatalogConfig {
  supabaseUrl: string;
  supabaseKey: string;
  /** Public site, used for page links in results. */
  siteUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

export class CatalogError extends Error {}

/** Strip characters that have meaning in PostgREST filter syntax (same rule as src/lib/data/supabase.ts). */
export function safeTerm(t: string): string {
  return t.replace(/[^\p{L}\p{N}.+#_-]/gu, "").slice(0, 40);
}

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FULL_NAME_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

const LIST_COLUMNS =
  "slug, owner, name, full_name, summary, description, stars, primary_language, last_pushed_at, is_archived, repository_categories(is_primary, categories(slug)), repository_content(repository_id)";

interface ListRow {
  slug: string;
  owner: string;
  name: string;
  full_name: string;
  summary: string | null;
  description: string | null;
  stars: number;
  primary_language: string | null;
  last_pushed_at: string | null;
  is_archived: boolean;
  repository_categories: { is_primary: boolean; categories: { slug: string } | null }[] | null;
  repository_content: unknown;
}

export interface RepoListItem {
  name: string;
  full_name: string;
  slug: string;
  summary: string | null;
  stars: number;
  language: string | null;
  categories: string[];
  activity: string;
  has_install_guide: boolean;
  page_url: string;
  github_url: string;
}

export interface Category {
  slug: string;
  name: string;
  description: string;
}

type Json = Record<string, unknown>;

export function createCatalog(config: CatalogConfig) {
  const doFetch = config.fetch ?? fetch;
  const now = config.now ?? (() => new Date());
  const site = config.siteUrl.replace(/\/$/, "");
  const base = `${config.supabaseUrl.replace(/\/$/, "")}/rest/v1`;

  async function get<T>(table: string, params: Record<string, string>): Promise<T> {
    const url = `${base}/${table}?${new URLSearchParams(params).toString()}`;
    const res = await doFetch(url, { headers: { apikey: config.supabaseKey, accept: "application/json" } });
    if (!res.ok) throw new CatalogError(`The catalog database answered ${res.status}. Please try again later.`);
    return (await res.json()) as T;
  }

  const hasContent = (c: unknown) => (Array.isArray(c) ? c.length > 0 : Boolean(c));

  function toItem(r: ListRow): RepoListItem {
    return {
      name: r.name,
      full_name: r.full_name,
      slug: r.slug,
      summary: r.summary ?? r.description,
      stars: r.stars,
      language: r.primary_language,
      categories: [...(r.repository_categories ?? [])]
        .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
        .map((c) => c.categories?.slug)
        .filter((s): s is string => !!s),
      activity: activityStatus(r.last_pushed_at, r.is_archived, now()),
      has_install_guide: hasContent(r.repository_content),
      page_url: `${site}/repo/${r.slug}`,
      github_url: `https://github.com/${r.full_name}`,
    };
  }

  /** Published repos with optional filters; `select` gains the inner join only when filtering by category. */
  function listParams(opts: { category?: string; language?: string; limit: number }): Record<string, string> {
    const p: Record<string, string> = {
      select: LIST_COLUMNS + (opts.category ? ", cat_filter:repository_categories!inner(categories!inner(slug))" : ""),
      status: "eq.published",
      limit: String(opts.limit),
    };
    if (opts.category) p["cat_filter.categories.slug"] = `eq.${opts.category}`;
    if (opts.language) p.primary_language = `ilike.${opts.language}`;
    return p;
  }

  async function listCategories(): Promise<Category[]> {
    const rows = await get<{ slug: string; name: string; description: string | null }[]>("categories", {
      select: "slug, name, description",
      order: "sort_order",
    });
    return rows.map((c) => ({ slug: c.slug, name: c.name, description: c.description ?? "" }));
  }

  async function searchRepos(opts: { query?: string; category?: string; language?: string; limit: number }): Promise<RepoListItem[]> {
    const terms = (opts.query ?? "").toLowerCase().split(/\s+/).map(safeTerm).filter(Boolean).slice(0, 4);
    const order = { order: "stars.desc,id" };
    if (!terms.length) return (await get<ListRow[]>("repositories", { ...listParams(opts), ...order })).map(toItem);

    // Name matches first (what people usually mean), then summary/description/topic/full-text matches.
    const rows = await get<ListRow[]>("repositories", {
      ...listParams(opts),
      ...order,
      and: `(${terms.map((t) => `name.ilike.*${t}*`).join(",")})`,
    });
    if (rows.length < opts.limit) {
      const broad = terms.map(
        (t) => `or(name.ilike.*${t}*,summary.ilike.*${t}*,description.ilike.*${t}*,topics.cs.{${t}},search_vector.wfts(english).${t})`,
      );
      const p = { ...listParams(opts), ...order, and: `(${broad.join(",")})` };
      rows.push(...(await get<ListRow[]>("repositories", p)));
    }
    const seen = new Set<string>();
    return rows.filter((r) => !seen.has(r.slug) && !!seen.add(r.slug)).slice(0, opts.limit).map(toItem);
  }

  async function newRepos(opts: { category?: string; limit: number }): Promise<RepoListItem[]> {
    const rows = await get<ListRow[]>("repositories", {
      ...listParams(opts),
      select: listParams(opts).select + ", published_at",
      order: "published_at.desc.nullslast,id",
    });
    return rows.map((r) => ({ ...toItem(r), published_at: (r as ListRow & { published_at: string | null }).published_at }));
  }

  async function categoryId(slug: string): Promise<string | null> {
    const rows = await get<{ id: string }[]>("categories", { select: "id", slug: `eq.${slug}`, limit: "1" });
    return rows[0]?.id ?? null;
  }

  /** Latest precomputed ranking board (never computed here; the daily job writes ranking_snapshots). */
  async function ranking(period: "all_time" | "weekly" | "monthly", category: string | undefined, limit: number) {
    const scope: Record<string, string> = { period: `eq.${period}` };
    if (category) {
      const id = await categoryId(category);
      if (!id) return { calculatedAt: null, rows: [] as { rank: number; starGrowth: number | null; previousRank: number | null; repo: RepoListItem }[] };
      scope.category_id = `eq.${id}`;
    } else {
      scope.category_id = "is.null";
    }
    const latest = await get<{ calculated_at: string }[]>("ranking_snapshots", {
      select: "calculated_at",
      ...scope,
      order: "calculated_at.desc",
      limit: "1",
    });
    if (!latest[0]) return { calculatedAt: null, rows: [] };
    const rows = await get<{ rank: number; star_growth: number | null; previous_rank: number | null; repositories: ListRow | null }[]>(
      "ranking_snapshots",
      {
        select: `rank, star_growth, previous_rank, repositories(${LIST_COLUMNS})`,
        ...scope,
        calculated_at: `eq.${latest[0].calculated_at}`,
        order: "rank",
        limit: String(limit),
      },
    );
    return {
      calculatedAt: latest[0].calculated_at,
      rows: rows
        .filter((r) => r.repositories)
        .map((r) => ({ rank: r.rank, starGrowth: r.star_growth, previousRank: r.previous_rank, repo: toItem(r.repositories!) })),
    };
  }

  /** One repo with its full guide, by slug, owner/name or GitHub URL. Null when not published here. */
  async function getRepo(ref: string): Promise<Json | null> {
    const id = parseRepoRef(ref);
    if (!id) return null;
    const select =
      "slug, owner, name, full_name, github_url, homepage_url, summary, description, kind, primary_language, license_key, topics, stars, forks, open_issues, is_archived, last_pushed_at, stats_checked_at, published_at, difficulty, " +
      "repository_categories(is_primary, categories(slug)), " +
      "repository_content(overview, sixty_seconds, features, strengths, limitations, use_cases, costs, troubleshooting, best_for, install_meta, source_urls, source_commit_sha, last_reviewed_at), " +
      "installation_guides(operating_system, method, label, sort_order, prerequisites, instructions, environment, expected_output, verification_status, source_url, status), " +
      "tutorials(title, content, source_url, status, created_at)";
    const filter: Record<string, string> = { [id.kind]: `eq.${id.value}` };
    let rows = await get<Json[]>("repositories", { select, status: "eq.published", ...filter, limit: "1" });
    if (!rows[0]) {
      // Renamed repos keep their old slug / owner/name as an alias.
      const aliasFilter: Record<string, string> = { [id.kind === "slug" ? "alias_slug" : "alias_full_name"]: `eq.${id.value}` };
      const alias = await get<{ repositories: { slug: string } | null }[]>("repository_aliases", {
        select: "repositories(slug)",
        ...aliasFilter,
        limit: "1",
      });
      const slug = alias[0]?.repositories?.slug;
      if (slug) rows = await get<Json[]>("repositories", { select, status: "eq.published", slug: `eq.${slug}`, limit: "1" });
    }
    return rows[0] ? toDetail(rows[0]) : null;
  }

  function toDetail(r: Json): Json {
    const content = (Array.isArray(r.repository_content) ? r.repository_content[0] : r.repository_content) as Json | null | undefined;
    const guides = ((r.installation_guides as Json[]) ?? [])
      .filter((g) => g.status === "published")
      .sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
    const tutorial = ((r.tutorials as Json[]) ?? [])
      .filter((t) => t.status === "published")
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
    const meta = (content?.install_meta ?? {}) as Json;
    const slug = String(r.slug);
    const categories = ((r.repository_categories as { is_primary: boolean; categories: { slug: string } | null }[]) ?? [])
      .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
      .map((c) => c.categories?.slug)
      .filter(Boolean);

    const detail: Json = {
      name: r.name,
      full_name: r.full_name,
      slug,
      page_url: `${site}/repo/${slug}`,
      github_url: r.github_url,
      homepage_url: r.homepage_url ?? null,
      summary: r.summary ?? null,
      github_description: r.description ?? null,
      kind: r.kind ?? null,
      language: r.primary_language ?? null,
      license: r.license_key ?? null,
      topics: r.topics ?? [],
      categories,
      difficulty: r.difficulty ?? null,
      stats: {
        stars: r.stars,
        forks: r.forks,
        open_issues: r.open_issues,
        last_pushed_at: r.last_pushed_at ?? null,
        activity: activityStatus((r.last_pushed_at as string | null) ?? null, Boolean(r.is_archived), now()),
        archived: Boolean(r.is_archived),
        as_of: r.stats_checked_at ?? null,
      },
    };
    if (!content) {
      detail.guide = null;
      detail.note = "No AIRepoHub guide for this repository yet. Use its GitHub README for install steps.";
      return detail;
    }
    // Weakest status across guides, so one unverified guide is never hidden (same rule as the site).
    const verification = guides.some((g) => g.verification_status === "awaiting_verification")
      ? "awaiting_verification"
      : guides.some((g) => g.verification_status === "official_docs")
        ? "official_docs"
        : guides.length
          ? "verified"
          : "awaiting_verification";
    const tc = (tutorial?.content ?? {}) as Json;
    detail.guide = {
      overview: content.overview ?? [],
      at_a_glance: content.sixty_seconds ?? {},
      best_for: content.best_for ?? [],
      features: content.features ?? [],
      use_cases: content.use_cases ?? [],
      strengths: content.strengths ?? [],
      limitations: content.limitations ?? [],
      install: {
        verification,
        verification_meaning: VERIFICATION_MEANING[verification],
        note: meta.verificationNote ?? null,
        supported_os: meta.supportedOs ?? [],
        prerequisites: guides[0]?.prerequisites ?? [],
        methods: guides.map((g) => ({
          os: g.operating_system,
          label: g.label ?? g.operating_system,
          method: g.method,
          steps: g.instructions ?? [],
          environment: g.environment ?? [],
          expected_output: g.expected_output ?? null,
          source_url: g.source_url,
        })),
        first_run: meta.firstRun ?? [],
        source_url: meta.sourceUrl ?? guides[0]?.source_url ?? null,
      },
      tutorial: tutorial
        ? {
            title: tutorial.title,
            use_case: tc.useCase ?? null,
            setup: tc.setup ?? [],
            steps: tc.steps ?? [],
            expected: tc.expected ?? null,
            next_steps: tc.nextSteps ?? [],
            source_url: tutorial.source_url ?? null,
          }
        : null,
      costs: Array.isArray(content.costs) ? content.costs : [],
      troubleshooting: content.troubleshooting ?? [],
      sources: content.source_urls ?? [],
      source_commit_sha: content.source_commit_sha ?? null,
      last_reviewed_at: content.last_reviewed_at ?? null,
    };
    return detail;
  }

  return { listCategories, searchRepos, newRepos, ranking, getRepo, categoryId };
}

export type Catalog = ReturnType<typeof createCatalog>;

export const VERIFICATION_MEANING: Record<string, string> = {
  verified: "AIRepoHub ran these steps in a real, safe test.",
  official_docs: "Copied from the project's own documentation at a pinned commit; not run by AIRepoHub.",
  awaiting_verification: "Not yet checked against a real run; follow the project's README if anything differs.",
};

/** Accepts a site slug, `owner/name`, or a github.com / airepohub.dev URL. */
export function parseRepoRef(input: string): { kind: "slug" | "full_name"; value: string } | null {
  let s = input.trim();
  const url = /^https?:\/\/(?:www\.)?(github\.com|airepohub\.dev)\/(.+)$/i.exec(s);
  if (url) {
    const path = url[2].replace(/[?#].*$/, "").replace(/\.git$/, "").replace(/\/+$/, "");
    if (url[1].toLowerCase() === "github.com") s = path.split("/").slice(0, 2).join("/");
    else s = path.replace(/^repo\//, "");
  }
  if (FULL_NAME_RE.test(s)) return { kind: "full_name", value: s };
  const slug = s.toLowerCase();
  if (slug.length <= 120 && SLUG_RE.test(slug)) return { kind: "slug", value: slug };
  return null;
}

import { beforeEach, describe, expect, it } from "vitest";
import { parseRepoRef } from "@/worker/mcp/catalog";
import { handleMcpRequest, resetMcpState, type CacheLike, type McpDeps } from "@/worker/mcp/server";
import { TOOLS, normalizeArgs } from "@/worker/mcp/tools";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const NOW = new Date("2026-12-14T00:00:00Z");

const repoRow = (slug: string, extra: Record<string, unknown> = {}) => ({
  slug,
  owner: slug,
  name: slug,
  full_name: `${slug}/${slug}`,
  summary: `${slug} summary`,
  description: `${slug} description`,
  stars: 100,
  primary_language: "Python",
  last_pushed_at: "2026-12-01T00:00:00Z",
  is_archived: false,
  repository_categories: [{ is_primary: true, categories: { slug: "local-llms" } }],
  repository_content: null,
  ...extra,
});

const detailRow = {
  ...repoRow("ollama", { full_name: "ollama/ollama", stars: 190000 }),
  github_url: "https://github.com/ollama/ollama",
  homepage_url: "https://ollama.com",
  kind: "app",
  license_key: "MIT",
  topics: ["llm"],
  forks: 10,
  open_issues: 5,
  stats_checked_at: "2026-12-13T05:00:00Z",
  published_at: "2026-11-25T00:00:00Z",
  difficulty: "beginner",
  repository_content: {
    overview: ["Runs models locally."],
    sixty_seconds: { whatItDoes: "x" },
    features: [],
    strengths: [],
    limitations: ["Needs RAM"],
    use_cases: [],
    costs: [{ item: "Software", cost: "Free" }],
    troubleshooting: [],
    best_for: [],
    install_meta: { firstRun: [{ code: "ollama", lang: "bash", title: "Start" }], supportedOs: ["Linux"], sourceUrl: "https://github.com/ollama/ollama/blob/abc/README.md" },
    source_urls: ["https://github.com/ollama/ollama"],
    source_commit_sha: "abc",
    last_reviewed_at: "2026-11-25T00:00:00Z",
  },
  installation_guides: [
    { operating_system: "all", method: "docker", label: "Docker", sort_order: 2, prerequisites: [], instructions: [{ title: "b" }], environment: [], expected_output: null, verification_status: "official_docs", source_url: "u", status: "published" },
    { operating_system: "linux", method: "script", label: "Linux", sort_order: 1, prerequisites: ["curl"], instructions: [{ title: "a" }], environment: [], expected_output: null, verification_status: "official_docs", source_url: "u", status: "published" },
    { operating_system: "macos", method: "draft", label: "Draft", sort_order: 0, prerequisites: [], instructions: [], environment: [], expected_output: null, verification_status: "verified", source_url: "u", status: "draft" },
  ],
  tutorials: [],
};

/** Fake PostgREST: answers by table and records every URL. */
function fakeDb() {
  const calls: URL[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    expect(new Headers(init?.headers).get("apikey")).toBe("pk");
    const table = url.pathname.split("/").pop();
    const q = url.searchParams;
    let body: unknown = [];
    if (table === "categories") {
      body = q.get("slug") === "eq.local-llms" ? [{ id: "cat-1" }] : q.has("slug") ? [] : [{ slug: "local-llms", name: "Local LLMs", description: "Run models" }];
    } else if (table === "repositories") {
      if (q.get("slug") === "eq.ollama" || q.get("full_name") === "eq.ollama/ollama") body = [detailRow];
      else if (q.has("slug") || q.has("full_name")) body = [];
      else if (q.get("and")?.startsWith("(name.ilike")) body = [repoRow("ollama")];
      else body = [repoRow("ollama"), repoRow("open-webui")];
    } else if (table === "repository_aliases") {
      body = q.get("alias_slug") === "eq.old-ollama" ? [{ repositories: { slug: "ollama" } }] : [];
    } else if (table === "ranking_snapshots") {
      if (q.get("select") === "calculated_at") body = q.get("period") === "eq.monthly" ? [] : [{ calculated_at: "2026-12-13T05:20:00Z" }];
      else
        body = [
          { rank: 1, star_growth: 50, previous_rank: 2, repositories: repoRow("a") },
          { rank: 2, star_growth: 500, previous_rank: 1, repositories: repoRow("b") },
          { rank: 3, star_growth: 0, previous_rank: null, repositories: repoRow("c") },
        ];
    }
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, fetchFn };
}

function memoryCache(): CacheLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async match(req) {
      const v = store.get(req.url);
      return v === undefined ? undefined : new Response(v);
    },
    async put(req, res) {
      store.set(req.url, await res.text());
    },
  };
}

function setup(overrides: Partial<McpDeps> = {}) {
  const db = fakeDb();
  const cache = memoryCache();
  const deps: McpDeps = { supabaseUrl: "https://db.example", supabaseKey: "pk", siteUrl: "https://airepohub.dev", fetch: db.fetchFn, cache, now: () => NOW, version: "v1", ...overrides };
  let n = 0;
  async function rpc(method: string, params?: unknown, headers: Record<string, string> = {}) {
    const res = await handleMcpRequest(
      new Request("https://airepohub.dev/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "cf-connecting-ip": "1.2.3.4", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, ...(params === undefined ? {} : { params }) }),
      }),
      deps,
    );
    return { res, body: res.status === 202 ? null : ((await res.json()) as Body) };
  }
  const call = (name: string, args?: unknown) => rpc("tools/call", { name, arguments: args });
  return { db, cache, deps, rpc, call };
}

beforeEach(() => resetMcpState());

describe("MCP protocol", () => {
  it("negotiates a legacy version on initialize and lists tools without a session", async () => {
    const { rpc } = setup();
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(init.res.status).toBe(200);
    expect(init.res.headers.get("mcp-session-id")).toBeNull();
    expect(init.body!.result.protocolVersion).toBe("2025-06-18");
    expect(init.body!.result.capabilities.tools).toBeDefined();
    expect(init.body!.result.serverInfo.name).toBe("airepohub");

    const unknown = await rpc("initialize", { protocolVersion: "2024-01-01" });
    expect(unknown.body!.result.protocolVersion).toBe("2025-11-25");

    const list = await rpc("tools/list", {}, { "mcp-protocol-version": "2025-06-18" });
    expect(list.body!.result.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map((t) => t.name));
    for (const t of list.body!.result.tools) expect(t.annotations.readOnlyHint).toBe(true);
  });

  it("accepts notifications with 202 and no body", async () => {
    const { deps } = setup();
    const res = await handleMcpRequest(
      new Request("https://airepohub.dev/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }),
      deps,
    );
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });

  it("rejects bad JSON, batches, unknown methods and unknown legacy versions", async () => {
    const { deps, rpc } = setup();
    const post = (body: string) => handleMcpRequest(new Request("https://airepohub.dev/mcp", { method: "POST", body }), deps);
    expect((await post("{nope")).status).toBe(400);
    expect((await post("[]")).status).toBe(400);
    const unknown = await rpc("resources/list");
    expect(unknown.body!.error.code).toBe(-32601);
    const badVersion = await rpc("tools/list", {}, { "mcp-protocol-version": "1999-01-01" });
    expect(badVersion.res.status).toBe(400);
  });

  it("serves the stateless 2026-07-28 protocol with discover, resultType and header checks", async () => {
    const { rpc } = setup();
    const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } };
    const h = (method: string, extra: Record<string, string> = {}) => ({ "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...extra });

    const discover = await rpc("server/discover", meta, h("server/discover"));
    expect(discover.body!.result.resultType).toBe("complete");
    expect(discover.body!.result.supportedVersions).toContain("2026-07-28");
    expect(discover.body!.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("airepohub");

    const list = await rpc("tools/list", meta, h("tools/list"));
    expect(list.body!.result.tools).toHaveLength(TOOLS.length);
    expect(list.body!.result.cacheScope).toBe("public");

    const call = await rpc("tools/call", { ...meta, name: "list_categories", arguments: {} }, h("tools/call", { "mcp-name": "list_categories" }));
    expect(call.body!.result.resultType).toBe("complete");
    expect(call.body!.result.isError).toBe(false);

    const mismatch = await rpc("tools/list", meta, h("tools/call"));
    expect(mismatch.res.status).toBe(400);
    expect(mismatch.body!.error.code).toBe(-32020);

    const nameB64 = await rpc("tools/call", { ...meta, name: "list_categories" }, h("tools/call", { "mcp-name": `=?base64?${btoa("list_categories")}?=` }));
    expect(nameB64.body!.result.isError).toBe(false);

    const old = await rpc("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2030-01-01" } });
    expect(old.res.status).toBe(400);
    expect(old.body!.error.code).toBe(-32022);
    expect(old.body!.error.data.supported).toContain("2026-07-28");

    const missing = await rpc("prompts/list", meta, h("prompts/list"));
    expect(missing.res.status).toBe(404);
    expect(missing.body!.error.code).toBe(-32601);
  });

  it("answers GET with 405 for clients and a redirect for browsers, and handles CORS preflight", async () => {
    const { deps } = setup();
    const get = await handleMcpRequest(new Request("https://airepohub.dev/mcp", { headers: { accept: "text/event-stream" } }), deps);
    expect(get.status).toBe(405);
    const browser = await handleMcpRequest(new Request("https://airepohub.dev/mcp", { headers: { accept: "text/html" } }), deps);
    expect(browser.status).toBe(302);
    expect(browser.headers.get("location")).toBe("/agents");
    const pre = await handleMcpRequest(new Request("https://airepohub.dev/mcp", { method: "OPTIONS" }), deps);
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-headers")).toContain("mcp-protocol-version");
  });

  it("refuses a malformed Origin", async () => {
    const { deps } = setup();
    const res = await handleMcpRequest(
      new Request("https://airepohub.dev/mcp", { method: "POST", headers: { origin: "javascript:alert(1)" }, body: "{}" }),
      deps,
    );
    expect(res.status).toBe(403);
  });
});

describe("MCP tools", () => {
  it("searches name matches first and only published rows, with page links", async () => {
    const { call, db } = setup();
    const { body } = await call("search_repos", { query: "  Ollama ", limit: 5 });
    const out = body!.result.structuredContent;
    expect(out.results.map((r: { slug: string }) => r.slug)).toEqual(["ollama", "open-webui"]);
    expect(out.results[0].page_url).toBe("https://airepohub.dev/repo/ollama");
    expect(out.results[0].activity).toBe("active");
    expect(JSON.parse(body!.result.content[0].text)).toEqual(out);
    for (const url of db.calls) {
      expect(url.searchParams.get("status")).toBe("eq.published");
      expect(Number(url.searchParams.get("limit"))).toBeLessThanOrEqual(25);
    }
  });

  it("caches a tool answer by normalized arguments", async () => {
    const { call, db, cache } = setup();
    const first = await call("search_repos", { query: "Ollama" });
    expect(first.res.headers.get("x-mcp-cache")).toBe("MISS");
    const before = db.calls.length;
    const second = await call("search_repos", { query: " ollama ", limit: 10 });
    expect(second.res.headers.get("x-mcp-cache")).toBe("HIT");
    expect(db.calls.length).toBe(before);
    expect(second.body!.result.structuredContent).toEqual(first.body!.result.structuredContent);
    expect([...cache.store.keys()][0]).toContain("/__mcp-cache/search_repos?");
    expect([...cache.store.keys()][0]).toContain("__v=v1");
  });

  it("returns a repo guide with only published install methods and the verification status", async () => {
    const { call } = setup();
    for (const ref of ["ollama", "ollama/ollama", "https://github.com/ollama/ollama", "https://airepohub.dev/repo/ollama", "old-ollama"]) {
      const { body } = await call("get_repo", { repo: ref });
      const repo = body!.result.structuredContent.repository;
      expect(repo.slug, ref).toBe("ollama");
      expect(repo.guide.install.methods.map((m: { label: string }) => m.label)).toEqual(["Linux", "Docker"]);
      expect(repo.guide.install.verification).toBe("official_docs");
      expect(repo.stats.as_of).toBe("2026-12-13T05:00:00Z");
    }
  });

  it("reports unknown repos, categories and bad input as tool errors the model can fix", async () => {
    const { call } = setup();
    const missing = await call("get_repo", { repo: "not-here" });
    expect(missing.body!.result.isError).toBe(true);
    expect(missing.body!.result.structuredContent.error).toContain("search_repos");
    const cat = await call("new_repos", { category: "nope" });
    expect(cat.body!.result.isError).toBe(true);
    const bad = await call("search_repos", { limit: 0, query: "x y" });
    expect(bad.body!.result.isError).toBe(true);
    const unknownTool = await call("delete_everything", {});
    expect(unknownTool.body!.error.code).toBe(-32602);
  });

  it("reads rankings from snapshots, trending sorts real growth only", async () => {
    const { call } = setup();
    const top = await call("top_repos", { period: "all_time", category: "local-llms" });
    const out = top.body!.result.structuredContent;
    expect(out.results.map((r: { rank: number }) => r.rank)).toEqual([1, 2, 3]);
    expect(out.results[0].star_growth).toBeUndefined();
    const monthly = await call("top_repos", { period: "monthly" });
    expect(monthly.body!.result.structuredContent.results).toEqual([]);
    expect(monthly.body!.result.structuredContent.note).toContain("all_time");
    const trending = await call("trending_repos", { limit: 5 });
    expect(trending.body!.result.structuredContent.results.map((r: { slug: string }) => r.slug)).toEqual(["b", "a"]);
  });

  it("rate-limits tool calls per client IP", async () => {
    const { call } = setup({ rateLimit: 3 });
    for (let i = 0; i < 3; i++) expect((await call("list_categories")).res.status).toBe(200);
    const limited = await call("list_categories");
    expect(limited.res.status).toBe(429);
    expect(limited.res.headers.get("retry-after")).toBeTruthy();
  });

  it("turns a database failure into a tool error, not a crash, and caches nothing", async () => {
    const { call, cache } = setup({ fetch: (async () => new Response("boom", { status: 503 })) as typeof fetch });
    const res = await call("list_categories");
    expect(res.body!.result.isError).toBe(true);
    expect(cache.store.size).toBe(0);
  });
});

describe("argument handling", () => {
  it("parses repo references", () => {
    expect(parseRepoRef("ollama")).toEqual({ kind: "slug", value: "ollama" });
    expect(parseRepoRef("Ollama/Ollama")).toEqual({ kind: "full_name", value: "Ollama/Ollama" });
    expect(parseRepoRef("https://github.com/ollama/ollama/tree/main/docs")).toEqual({ kind: "full_name", value: "ollama/ollama" });
    expect(parseRepoRef("https://github.com/ollama/ollama.git")).toEqual({ kind: "full_name", value: "ollama/ollama" });
    expect(parseRepoRef("drop table;")).toBeNull();
    expect(parseRepoRef("a,b)")).toBeNull();
  });

  it("strips PostgREST syntax from search input and caps limits", () => {
    expect(normalizeArgs("search_repos", { query: "llm", limit: 500 }).limit).toBe(25);
    expect(() => normalizeArgs("search_repos", {})).toThrow();
    expect(() => normalizeArgs("top_repos", { period: "daily" })).toThrow();
    expect(normalizeArgs("search_repos", { language: "C++)" }).language).toBe("C++");
  });
});

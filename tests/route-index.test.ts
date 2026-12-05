import { beforeEach, describe, expect, it } from "vitest";
import { decideRoute, loadRouteIndexFor, resetRouteIndexMemo } from "@/lib/route-index";

// Fake PostgREST: 2 published repos, one alias, two categories. Records every path requested.
function fakeFetcher() {
  const calls: string[] = [];
  const published = ["ollama", "open-webui"];
  const aliases: Record<string, string | null> = { "old-ollama": "ollama", "gone": null };
  const fetcher = async (path: string) => {
    calls.push(path);
    const inList = decodeURIComponent(/=in\.(\(.*\))/.exec(path)?.[1] ?? "()").slice(1, -1).split(",").map((v) => v.replace(/"/g, ""));
    if (path.startsWith("categories")) return [{ slug: "local-llms" }, { slug: "ai-agents" }];
    if (path.startsWith("repositories")) return published.filter((s) => inList.includes(s)).map((slug) => ({ slug }));
    if (path.startsWith("repository_aliases"))
      return inList.filter((s) => s in aliases).map((s) => ({ alias_slug: s, repositories: aliases[s] ? { slug: aliases[s] } : null }));
    throw new Error(path);
  };
  return { calls, fetcher };
}

const decide = async (path: string, f: ReturnType<typeof fakeFetcher>, now = 0) => {
  const index = await loadRouteIndexFor(path, now, f.fetcher);
  return index ? decideRoute(path, index) : null;
};

beforeEach(() => resetRouteIndexMemo());

describe("per-slug route index (proxy)", () => {
  it("decides like the full index did", async () => {
    const f = fakeFetcher();
    expect(await decide("/repo/ollama", f)).toEqual({ action: "next" });
    expect(await decide("/repo/Ollama", f)).toEqual({ action: "redirect", location: "/repo/ollama" });
    expect(await decide("/repo/old-ollama", f)).toEqual({ action: "redirect", location: "/repo/ollama" });
    expect(await decide("/repo/gone", f)).toEqual({ action: "not_found" });
    expect(await decide("/repo/nope", f)).toEqual({ action: "not_found" });
    expect(await decide("/repo/%E0%A4%A", f)).toEqual({ action: "not_found" });
    expect(await decide("/categories/local-llms", f)).toEqual({ action: "next" });
    expect(await decide("/categories/Local-LLMs", f)).toEqual({ action: "redirect", location: "/categories/local-llms" });
    expect(await decide("/categories/nope", f)).toEqual({ action: "not_found" });
    expect(await decide("/about", f)).toEqual({ action: "next" });
  });

  it("asks only for the requested slug, never the whole catalog, and memoizes for 5 minutes", async () => {
    const f = fakeFetcher();
    await decide("/repo/ollama", f, 0);
    await decide("/repo/ollama", f, 60_000);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toContain("slug=in.");
    expect(f.calls[0]).not.toContain("limit=1000");
    await decide("/repo/ollama", f, 6 * 60_000);
    expect(f.calls).toHaveLength(2);
    await decide("/repo/nope", f, 0); // unknown: repo lookup + alias lookup
    expect(f.calls).toHaveLength(4);
  });

  it("fails open when Supabase is unreachable", async () => {
    const index = await loadRouteIndexFor("/repo/ollama", 0, async () => {
      throw new Error("down");
    });
    expect(index).toBeNull();
  });

  it("strips quotes so a slug can't break out of the in.() list", async () => {
    const f = fakeFetcher();
    await decide('/repo/a%22)%2Cb', f);
    expect(decodeURIComponent(f.calls[0])).toContain('in.("a),b")');
  });
});

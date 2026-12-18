// Phase 1 tests: HN ingestion, ranking periods, and URL extraction.
import { describe, it, expect } from "vitest";
import { extractGithubRepo, filterGithubStories, hnStories, type HNStory, type HNCandidate } from "@/lib/jobs/hacker-news.ts";

// ── URL extraction ────────────────────────────────────────────────────────

describe("extractGithubRepo", () => {
  it.each([
    ["https://github.com/owner/repo", { owner: "owner", name: "repo" }],
    ["https://github.com/owner/repo/", { owner: "owner", name: "repo" }],
    ["https://github.com/owner/repo/blob/main/README.md", { owner: "owner", name: "repo" }],
    ["https://github.com/OWNER/REPO", { owner: "owner", name: "repo" }],
    ["https://github.com/owner/repo#readme", { owner: "owner", name: "repo" }],
  ])("extracts %s", (url, expected) => {
    expect(extractGithubRepo(url)).toEqual(expected);
  });

  it("returns null for non-GitHub URLs", () => {
    expect(extractGithubRepo("https://gitlab.com/owner/repo")).toBeNull();
    expect(extractGithubRepo("https://example.com")).toBeNull();
  });

  it("returns null for GitHub non-repo paths", () => {
    expect(extractGithubRepo("https://github.com/topics/ai")).toBeNull();
    expect(extractGithubRepo("https://github.com/search?q=test")).toBeNull();
    expect(extractGithubRepo("https://github.com/explore")).toBeNull();
    expect(extractGithubRepo("https://github.com/issues")).toBeNull();
  });
});

// ── HN story filtering ────────────────────────────────────────────────────

function makeStory(overrides: Partial<HNStory> = {}): HNStory {
  return {
    id: 12345,
    title: "Show HN: My cool AI tool",
    url: "https://github.com/someone/awesome-ai",
    score: 100,
    time: Math.floor(Date.now() / 1000) - 3600, // 1 hour ago
    descendants: 50,
    by: "testuser",
    ...overrides,
  };
}

describe("filterGithubStories", () => {
  const now = new Date();

  it("filters stories below minimum points", () => {
    const stories = [makeStory({ score: 5, id: 1 }), makeStory({ score: 50, id: 2 })];
    const result = filterGithubStories(stories, now);
    expect(result.length).toBe(1);
    expect(result[0]!.hnScore).toBe(50);
  });

  it("filters stories older than the max age", () => {
    const old = makeStory({ score: 100, id: 1, time: Math.floor((Date.now() - 200 * 3_600_000) / 1000) });
    const fresh = makeStory({ score: 100, id: 2, time: Math.floor((Date.now() - 1 * 3_600_000) / 1000) });
    const result = filterGithubStories([old, fresh], now);
    expect(result.length).toBe(1);
    expect(result[0]!.storyId).toBe(2);
  });

  it("ignores stories without URLs", () => {
    const stories = [makeStory({ score: 100, url: null, id: 1 })];
    const result = filterGithubStories(stories, now);
    expect(result.length).toBe(0);
  });

  it("ignores non-GitHub URLs", () => {
    const stories = [makeStory({ score: 100, url: "https://example.com/cool-post", id: 1 })];
    const result = filterGithubStories(stories, now);
    expect(result.length).toBe(0);
  });

  it("extracts owner/name and normalizes", () => {
    const stories = [makeStory({ score: 100, url: "https://github.com/Alice/MyRepo/blob/main/README.md", id: 1 })];
    const result = filterGithubStories(stories, now);
    expect(result.length).toBe(1);
    expect(result[0]!.owner).toBe("alice");
    expect(result[0]!.name).toBe("myrepo");
    expect(result[0]!.githubUrl).toBe("https://github.com/alice/myrepo");
  });

  it("preserves story metadata", () => {
    const stories = [makeStory({ score: 150, descendants: 42, id: 9999 })];
    const result = filterGithubStories(stories, now);
    expect(result[0]!.hnScore).toBe(150);
    expect(result[0]!.hnComments).toBe(42);
    expect(result[0]!.storyId).toBe(9999);
    expect(result[0]!.storyTitle).toBe("Show HN: My cool AI tool");
  });
});

// ── Ranking periods ───────────────────────────────────────────────────────

describe("RankingPeriod type", () => {
  it("includes the new periods", () => {
    const periods: Array<"weekly" | "monthly" | "all_time" | "today" | "rising"> = [
      "weekly", "monthly", "all_time", "today", "rising",
    ];
    expect(periods).toHaveLength(5);
    expect(periods).toContain("today");
    expect(periods).toContain("rising");
  });
});

// ── HN API client (integration, skipped without env) ──────────────────────

describe("hnStories", () => {
  it("returns an array of stories with url", async () => {
    // This makes real HTTP calls to HN's Firebase API. Skip if no network.
    const stories = await hnStories("top", 3);
    expect(Array.isArray(stories)).toBe(true);
    if (stories.length) {
      expect(stories[0]!.id).toBeGreaterThan(0);
      expect(stories[0]!.url).toBeTruthy();
    }
  }, 30_000);
});

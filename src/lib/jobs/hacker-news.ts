// Hacker News source for discovery (requirements §4.1).
// Uses the official HN Firebase API: https://github.com/HackerNews/API
// Fetches top/new/show story lists, filters for genuine GitHub repository links,
// normalizes URLs and feeds candidates into the discovery queue.

/** Minimum HN points to consider a story worth reviewing. */
export const HN_MIN_POINTS = 20;

/** How old a story can be (hours) before we skip it. */
export const HN_MAX_AGE_HOURS = 168; // 7 days

/** Pause between HN API calls (ms). HN has no documented rate limit but 500ms is polite. */
const HN_PAUSE_MS = 500;

const HN_API = "https://hacker-news.firebaseio.com/v0";

// ── Types ─────────────────────────────────────────────────────────────────

export interface HNStory {
  id: number;
  title: string;
  url: string | null;
  score: number;
  time: number; // Unix epoch
  descendants: number; // comment count
  by: string;
}

export interface HNCandidate {
  /** HN story id */
  storyId: number;
  /** GitHub owner/name extracted from URL */
  owner: string;
  name: string;
  /** Normalized GitHub URL */
  githubUrl: string;
  /** HN story title (may include extra context) */
  storyTitle: string;
  /** HN score at discovery time */
  hnScore: number;
  /** Comment count at discovery time */
  hnComments: number;
  /** Story age in hours */
  ageHours: number;
}

// ── HN API client ─────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function hnFetch<T>(path: string): Promise<T> {
  const res = await fetch(`${HN_API}${path}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`HN API ${path}: ${res.status}`);
  if (res.status === 429) throw new Error(`HN rate limit: ${res.status}`);
  return res.json();
}

/** Fetch ids for a story list (top, new, show, ask, best). */
export async function hnStoryIds(list: "top" | "new" | "show" | "ask" | "best"): Promise<number[]> {
  return hnFetch<number[]>(`/${list}stories.json`);
}

/** Fetch a single story by id. */
export async function hnStory(id: number): Promise<HNStory> {
  return hnFetch<HNStory>(`/item/${id}.json`);
}

/** Fetch the first `count` stories from a list (only ones with URLs). */
export async function hnStories(list: "top" | "new" | "show" | "ask" | "best", count = 50): Promise<HNStory[]> {
  const ids = await hnStoryIds(list);
  const out: HNStory[] = [];
  for (let i = 0; i < ids.length && out.length < count; i++) {
    const story = await hnStory(ids[i]!);
    if (story.url) out.push(story);
    await sleep(HN_PAUSE_MS);
  }
  return out;
}

// ── GitHub URL detection ──────────────────────────────────────────────────

/** Match github.com/owner/name (possibly with trailing slash or file path). */
const GH_RE = /github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/|$|#|\?)/i;

/** Path segments that are not repository pages. */
const NON_REPO = new Set([
  "topics", "trending", "search", "explore", "pulls", "issues",
  "marketplace", "sponsors", "settings", "notifications", "organizations", "new",
]);

/**
 * Extract a canonical GitHub owner/name from a URL.
 * Returns null if the URL is not a GitHub repository link.
 */
export function extractGithubRepo(url: string): { owner: string; name: string } | null {
  const m = GH_RE.exec(url);
  if (!m) return null;
  const [, owner, name] = m;
  if (NON_REPO.has(owner.toLowerCase()) || NON_REPO.has(name.toLowerCase())) return null;
  return { owner: owner.toLowerCase(), name: name.toLowerCase() };
}

/** Normalize a GitHub URL to https://github.com/owner/name */
export function normalizeGithubUrl(owner: string, name: string): string {
  return `https://github.com/${owner}/${name}`;
}

// ── Story filtering ───────────────────────────────────────────────────────

/**
 * HN stories that are genuine GitHub repository links and meet our thresholds.
 */
export function filterGithubStories(stories: HNStory[], now: Date): HNCandidate[] {
  const cutoff = now.getTime() - HN_MAX_AGE_HOURS * 3_600_000;
  return stories
    .filter((s) => s.score >= HN_MIN_POINTS)
    .filter((s) => s.time * 1_000 >= cutoff)
    .map((s) => {
      const repo = extractGithubRepo(s.url!);
      return { story: s, repo };
    })
    .filter((x) => x.repo !== null)
    .map(({ story: s, repo }) => {
      const { owner, name } = repo!;
      return {
        storyId: s.id,
        owner,
        name,
        githubUrl: normalizeGithubUrl(owner, name),
        storyTitle: s.title,
        hnScore: s.score,
        hnComments: s.descendants,
        ageHours: Math.round((now.getTime() - s.time * 1_000) / 3_600_000),
      };
    });
}

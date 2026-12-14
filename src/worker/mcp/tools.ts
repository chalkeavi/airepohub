// MCP tool definitions and their implementations over the read-only catalog (decision #48).
// Every tool only reads published data; nothing here writes, calls a model or reaches GitHub.

import { CatalogError, type Catalog } from "./catalog";

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const limitProp = (max: number, def: number) => ({
  type: "integer",
  minimum: 1,
  maximum: max,
  default: def,
  description: `How many repositories to return (1-${max}, default ${def}).`,
});
const categoryProp = {
  type: "string",
  description: "Category slug from list_categories, e.g. \"ai-agents\" or \"local-llms\".",
};

/** Listed in a fixed order (the spec asks for deterministic tools/list output). */
export const TOOLS: ToolDefinition[] = [
  {
    name: "search_repos",
    title: "Search AI repositories",
    description:
      "Search AIRepoHub's catalog of open-source AI GitHub repositories by keywords (name, summary, topics), optionally within a category or programming language. Returns plain-English one-line summaries, GitHub stars, activity and whether a full install guide exists. Use get_repo for details.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 120, description: "Keywords, e.g. \"local llm chat\" or \"web scraping agent\"." },
        category: categoryProp,
        language: { type: "string", maxLength: 40, description: "Primary programming language, e.g. \"Python\" or \"TypeScript\"." },
        limit: limitProp(25, 10),
      },
      additionalProperties: false,
    },
    annotations: { title: "Search AI repositories", ...READ_ONLY },
  },
  {
    name: "get_repo",
    title: "Get repository guide",
    description:
      "Get one repository's AIRepoHub page as data: summary, stats, features, use cases, limitations, costs, troubleshooting, and the install guide with its verification status (verified, official_docs or awaiting_verification). Install steps come from the project's own docs; tell the user the verification status before running commands.",
    inputSchema: {
      type: "object",
      properties: {
        repo: {
          type: "string",
          maxLength: 300,
          description: "AIRepoHub slug (\"ollama\"), GitHub owner/name (\"ollama/ollama\"), or a github.com or airepohub.dev URL.",
        },
      },
      required: ["repo"],
      additionalProperties: false,
    },
    annotations: { title: "Get repository guide", ...READ_ONLY },
  },
  {
    name: "top_repos",
    title: "Top-ranked AI repositories",
    description:
      "The AIRepoHub leaderboard: top repositories overall or in a category, from the daily ranking (stars, star growth, activity, docs quality, forks). period=all_time is always available; weekly and monthly need enough star history and may be empty.",
    inputSchema: {
      type: "object",
      properties: {
        period: { type: "string", enum: ["all_time", "weekly", "monthly"], default: "all_time" },
        category: categoryProp,
        limit: limitProp(25, 10),
      },
      additionalProperties: false,
    },
    annotations: { title: "Top-ranked AI repositories", ...READ_ONLY },
  },
  {
    name: "trending_repos",
    title: "Trending AI repositories",
    description: "Repositories that gained the most GitHub stars over the last 7 days, measured from AIRepoHub's own daily star snapshots.",
    inputSchema: {
      type: "object",
      properties: { limit: limitProp(25, 10) },
      additionalProperties: false,
    },
    annotations: { title: "Trending AI repositories", ...READ_ONLY },
  },
  {
    name: "new_repos",
    title: "Newly added repositories",
    description: "Repositories most recently added to AIRepoHub, newest first, optionally within a category.",
    inputSchema: {
      type: "object",
      properties: { category: categoryProp, limit: limitProp(25, 10) },
      additionalProperties: false,
    },
    annotations: { title: "Newly added repositories", ...READ_ONLY },
  },
  {
    name: "list_categories",
    title: "List categories",
    description: "All AIRepoHub categories (slug, name, description). Use a slug as the category filter of the other tools.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "List categories", ...READ_ONLY },
  },
];

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
export const isToolName = (name: unknown): name is string => typeof name === "string" && TOOL_NAMES.has(name);

/** Raised for bad arguments: reported to the model as a tool error it can correct. */
export class ToolInputError extends Error {}

type Args = Record<string, unknown>;

function str(args: Args, key: string, max: number): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new ToolInputError(`"${key}" must be a string.`);
  const s = v.trim();
  if (s.length > max) throw new ToolInputError(`"${key}" is too long (max ${max} characters).`);
  return s || undefined;
}

function int(args: Args, key: string, def: number, max: number): number {
  const v = args[key];
  if (v === undefined || v === null) return def;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new ToolInputError(`"${key}" must be a whole number from 1 to ${max}.`);
  return Math.min(n, max);
}

function category(args: Args): string | undefined {
  const c = str(args, "category", 60)?.toLowerCase();
  if (c && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c)) throw new ToolInputError(`Unknown category "${c}". Call list_categories for valid slugs.`);
  return c;
}

/**
 * Normalized arguments for a tool: validates input and fills defaults, so equal requests share one cache
 * entry (`search_repos {query:" Ollama "}` and `{query:"ollama", limit:10}` are the same lookup).
 */
export function normalizeArgs(tool: string, raw: unknown): Args {
  if (raw !== undefined && raw !== null && (typeof raw !== "object" || Array.isArray(raw))) throw new ToolInputError("Arguments must be an object.");
  const args = (raw ?? {}) as Args;
  switch (tool) {
    case "search_repos": {
      const query = str(args, "query", 120)?.toLowerCase().replace(/\s+/g, " ");
      const language = str(args, "language", 40)?.replace(/[^\p{L}\p{N}+#. -]/gu, "");
      const cat = category(args);
      if (!query && !cat && !language) throw new ToolInputError("Give a query, a category or a language.");
      if (query && query.replace(/[^\p{L}\p{N}]/gu, "").length < 2) throw new ToolInputError("The query needs at least 2 letters or digits.");
      return { query, category: cat, language, limit: int(args, "limit", 10, 25) };
    }
    case "get_repo": {
      const repo = str(args, "repo", 300);
      if (!repo) throw new ToolInputError('"repo" is required: a slug like "ollama" or owner/name like "ollama/ollama".');
      return { repo };
    }
    case "top_repos": {
      const period = args.period ?? "all_time";
      if (period !== "all_time" && period !== "weekly" && period !== "monthly") throw new ToolInputError('"period" must be all_time, weekly or monthly.');
      return { period, category: category(args), limit: int(args, "limit", 10, 25) };
    }
    case "trending_repos":
      return { limit: int(args, "limit", 10, 25) };
    case "new_repos":
      return { category: category(args), limit: int(args, "limit", 10, 25) };
    case "list_categories":
      return {};
    default:
      throw new ToolInputError(`Unknown tool ${tool}.`);
  }
}

/** How long a tool's answer may be reused (seconds). Rankings and stats change once a day. */
export const TOOL_TTL: Record<string, number> = {
  search_repos: 3600,
  get_repo: 6 * 3600,
  top_repos: 3 * 3600,
  trending_repos: 3 * 3600,
  new_repos: 1800,
  list_categories: 24 * 3600,
};

const ATTRIBUTION = "Data from AIRepoHub (https://airepohub.dev). Link page_url when you mention a repository.";

async function knownCategory(catalog: Catalog, slug: string | undefined): Promise<void> {
  if (slug && !(await catalog.categoryId(slug))) throw new ToolInputError(`Unknown category "${slug}". Call list_categories for valid slugs.`);
}

/** Runs a tool with normalized args and returns the JSON payload shown to the model. */
export async function runTool(catalog: Catalog, tool: string, args: Args): Promise<Record<string, unknown>> {
  switch (tool) {
    case "search_repos": {
      await knownCategory(catalog, args.category as string | undefined);
      const results = await catalog.searchRepos(args as { query?: string; category?: string; language?: string; limit: number });
      return {
        results,
        count: results.length,
        ...(results.length ? {} : { note: "No published repositories matched. Try fewer or broader keywords." }),
        attribution: ATTRIBUTION,
      };
    }
    case "get_repo": {
      const repo = await catalog.getRepo(args.repo as string);
      if (!repo) {
        throw new ToolInputError(
          `"${args.repo}" is not in AIRepoHub's published catalog. Use search_repos to find the right slug; AIRepoHub doesn't cover every GitHub repository.`,
        );
      }
      return { repository: repo, attribution: ATTRIBUTION };
    }
    case "top_repos": {
      await knownCategory(catalog, args.category as string | undefined);
      const period = args.period as "all_time" | "weekly" | "monthly";
      const board = await catalog.ranking(period, args.category as string | undefined, args.limit as number);
      return {
        period,
        category: args.category ?? null,
        calculated_at: board.calculatedAt,
        results: board.rows.map((r) => ({
          rank: r.rank,
          previous_rank: r.previousRank,
          star_growth: period === "all_time" ? undefined : r.starGrowth,
          ...r.repo,
        })),
        ...(board.rows.length
          ? {}
          : { note: period === "all_time" ? "No ranking has been calculated for this board yet." : `Not enough star history yet for a ${period} ranking. Try period=all_time.` }),
        how_ranked: "https://airepohub.dev/about#rankings",
        attribution: ATTRIBUTION,
      };
    }
    case "trending_repos": {
      // Same rule as the homepage: the latest weekly board, only real positive growth, biggest gain first.
      const board = await catalog.ranking("weekly", undefined, 100);
      const results = board.rows
        .filter((r) => (r.starGrowth ?? 0) > 0)
        .sort((a, b) => (b.starGrowth ?? 0) - (a.starGrowth ?? 0))
        .slice(0, args.limit as number)
        .map((r) => ({ stars_gained_7d: r.starGrowth, ...r.repo }));
      return {
        calculated_at: board.calculatedAt,
        results,
        ...(results.length ? {} : { note: "No star-growth data for the last 7 days yet." }),
        attribution: ATTRIBUTION,
      };
    }
    case "new_repos": {
      await knownCategory(catalog, args.category as string | undefined);
      const results = await catalog.newRepos(args as { category?: string; limit: number });
      return { results, attribution: ATTRIBUTION };
    }
    case "list_categories":
      return { categories: await catalog.listCategories(), attribution: ATTRIBUTION };
    default:
      throw new ToolInputError(`Unknown tool ${tool}.`);
  }
}

export { CatalogError };

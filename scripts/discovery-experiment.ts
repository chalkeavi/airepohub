// One-off, read-only experiment (thread "Find why discovery misses repos like echo-dot-assist"):
// for each candidate search rule, how many repos would be NEW (not on the site or in the queue)
// and pass relevance today vs. with proposed scoring. Writes nothing.
import type { GithubApi, GithubRepo } from "../src/lib/jobs/github.ts";
import { discoveryQueries, scoreRelevance } from "../src/lib/jobs/relevance.ts";
import type { JobStore } from "../src/lib/jobs/store.ts";

const EXTRA_TOPICS = new Set([
  "agent-skills", "claude-code", "claude-skills", "codex", "cursor", "mcp-server", "ai-agent", "agentic-ai", "agentic",
  "vibe-coding", "gemini-cli", "llama", "local-ai", "speech-to-text", "stt", "whisper", "voice-assistant", "comfyui",
  "multimodal", "llm-inference", "ai-coding", "coding-agent",
]);
const EXTRA_WORDS =
  /\b(claude|codex|cursor|gemini|openai|anthropic|ollama|mcp|agentic|agent skills?|coding agents?|speech[- ]to[- ]text|text[- ]to[- ]speech|voice assistant|wake word|whisper|llama|multimodal|deep learning|image generation|video generation|vision model)\b/i;

/** Proposed scoring: today's points plus broader AI signals. */
export function scoreV2(g: GithubRepo, now: Date) {
  const base = scoreRelevance(g, now);
  if (base.eligible) return base;
  if (base.reasons[0] === "fork" || base.reasons[0] === "archived" || base.reasons[0] === "curated list, not a tool") return base;
  const topics = (g.topics ?? []).map((t) => t.toLowerCase());
  const extraTopics = topics.filter((t) => EXTRA_TOPICS.has(t));
  const hadAiTopics = base.reasons.some((r) => r.startsWith("AI topics"));
  const hadWords = base.reasons.includes("AI terms in description");
  let score = base.score;
  if (extraTopics.length && !hadAiTopics) score += Math.min(0.3, 0.1 * extraTopics.length);
  const words = !!g.description && EXTRA_WORDS.test(g.description);
  if (words && !hadWords) score += 0.15;
  const isAi = hadAiTopics || hadWords || extraTopics.length > 0 || words;
  return { score, reasons: base.reasons, eligible: isAi && score >= 0.35 };
}

export async function runExperiment(github: GithubApi, store: JobStore, now: Date, log: (m: string) => void) {
  const known = await store.knownGithubIds();
  const day = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString().slice(0, 10);
  const since90 = day(90);
  const since30 = day(30);
  const rules: Record<string, string[]> = {
    current: discoveryQueries(since90),
    // Same topics, but only repos created recently, so the top results aren't the giants we already have.
    current_topics_new_only: ["llm", "ai-agents", "rag", "generative-ai", "local-llm", "stable-diffusion", "mcp", "ai-assistant"].map(
      (t) => `topic:${t} created:>=${since90} stars:>=100 fork:false archived:false`,
    ),
    extra_topics_new: ["agent-skills", "claude-code", "codex", "mcp-server", "ai-agent", "agentic-ai", "voice-assistant", "whisper", "comfyui", "ai"].map(
      (t) => `topic:${t} created:>=${since90} stars:>=100 fork:false archived:false`,
    ),
    // No topic at all: every new repo that got popular fast; relevance decides if it is AI.
    no_topic_new_500: [`created:>=${since90} stars:>=500 fork:false archived:false`],
    no_topic_new_200_30d: [`created:>=${since30} stars:>=200 fork:false archived:false`],
    keyword_new: ["claude", "codex", "\"coding agent\"", "\"agent skills\"", "llm", "\"AI agent\"", "\"voice assistant\""].map(
      (k) => `${k} in:name,description created:>=${since90} stars:>=200 fork:false archived:false`,
    ),
  };
  const out: Record<string, unknown> = {};
  const seenAll = new Map<number, GithubRepo>();
  for (const [name, queries] of Object.entries(rules)) {
    const fresh = new Map<number, GithubRepo>();
    const totals: Record<string, number> = {};
    for (const q of queries) {
      for (let page = 1; page <= (name.startsWith("no_topic") ? 10 : 3); page++) {
        let res;
        try {
          res = await github.searchPage!(q, page, 100);
        } catch (e) {
          log(`search failed ${q} p${page}: ${e instanceof Error ? e.message : e}`);
          await new Promise((r) => setTimeout(r, 65_000));
          continue;
        }
        if (page === 1) totals[q] = res.total;
        await new Promise((r) => setTimeout(r, 2_300));
        for (const g of res.items) {
          if (known.repositories.has(g.id) || known.queue.has(g.id)) continue;
          fresh.set(g.id, g);
          seenAll.set(g.id, g);
        }
        if (res.items.length < 100) break;
      }
    }
    const v1 = [...fresh.values()].filter((g) => scoreRelevance(g, now).eligible);
    const v2 = [...fresh.values()].filter((g) => scoreV2(g, now).eligible);
    out[name] = {
      totals,
      new_not_known: fresh.size,
      eligible_today: v1.length,
      eligible_proposed: v2.length,
      sample_proposed: v2
        .sort((a, b) => b.stargazers_count - a.stargazers_count)
        .map((g) => `${g.full_name} ★${g.stargazers_count} [${(g.topics ?? []).slice(0, 4).join(",")}] ${(g.description ?? "").slice(0, 110)}`),
    };
    log(`${name}: ${fresh.size} new, ${v1.length} eligible today, ${v2.length} eligible proposed`);
  }
  out.union = {
    new_not_known: seenAll.size,
    eligible_today: [...seenAll.values()].filter((g) => scoreRelevance(g, now).eligible).length,
    eligible_proposed: [...seenAll.values()].filter((g) => scoreV2(g, now).eligible).length,
  };
  console.log("EXPERIMENT_RESULT " + JSON.stringify(out));
}

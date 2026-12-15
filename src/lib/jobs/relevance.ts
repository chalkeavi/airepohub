// Discovery relevance: is a GitHub repo an AI tool worth a reviewer's time? Pure and explainable:
// every point comes with a reason that is stored in discovery_queue.relevance_reasons.
import type { GithubRepo } from "./github.ts";

const AI_TOPICS = new Set([
  "ai", "artificial-intelligence", "llm", "llms", "large-language-models", "machine-learning", "deep-learning",
  "generative-ai", "genai", "gpt", "chatgpt", "openai", "claude", "gemini", "ollama", "rag", "retrieval-augmented-generation",
  "agents", "ai-agents", "agent", "langchain", "stable-diffusion", "diffusion", "text-to-image", "text-to-video",
  "transformers", "nlp", "computer-vision", "speech-recognition", "tts", "embeddings", "vector-database", "mcp",
  "local-llm", "inference", "fine-tuning", "prompt-engineering", "copilot", "ai-assistant", "chatbot",
  // 2026-12-15: coding-agent, skills and voice topics that hand-added repos carried (tv-home, gstack, echo-dot-assist).
  "agent-skills", "claude-code", "claude-skills", "codex", "cursor", "mcp-server", "ai-agent", "agentic-ai", "agentic",
  "vibe-coding", "gemini-cli", "llama", "local-ai", "speech-to-text", "stt", "whisper", "voice-assistant", "comfyui",
  "multimodal", "llm-inference", "ai-coding", "coding-agent",
]);
const AI_WORDS =
  /\b(llms?|ai|gpt|agents?|rag|diffusion|transformer|language models?|machine learning|deep learning|neural|chatbot|embedding|inference|copilot|generative|claude|codex|gemini|openai|anthropic|ollama|mcp|agentic|llama|multimodal|speech[- ]to[- ]text|text[- ]to[- ]speech|voice assistant|wake word|whisper|image generation|video generation)\b/i;

/** Editorial exclusions (decisions #34, #37), checked on name/description/topics. */
export const EXCLUDED = /\b(leak(s|ed)?|jailbreak\w*|deep-?fakes?|face-?swap\w*|free[- ](gpt|chatgpt|claude|api)|gpt4free|reverse[- ]engineered api|nsfw|\w+2api)\b|prompts?_leaks/i;

export function editoriallyExcluded(g: GithubRepo): boolean {
  return EXCLUDED.test([g.full_name, g.description ?? "", ...(g.topics ?? [])].join(" "));
}

export interface Relevance {
  score: number; // 0–1
  reasons: string[];
  eligible: boolean;
}

export function scoreRelevance(repo: GithubRepo, now: Date): Relevance {
  const reasons: string[] = [];
  if (repo.fork) return { score: 0, reasons: ["fork"], eligible: false };
  if (repo.archived || repo.disabled) return { score: 0, reasons: ["archived"], eligible: false };

  const topics = (repo.topics ?? []).map((t) => t.toLowerCase());
  if (/^awesome[-_]/i.test(repo.name) || topics.some((t) => t === "awesome" || t === "awesome-list")) {
    return { score: 0, reasons: ["curated list, not a tool"], eligible: false };
  }

  if (editoriallyExcluded(repo)) return { score: 0, reasons: ["excluded kind of repo (decisions #34/#37)"], eligible: false };

  let score = 0;
  const aiTopics = topics.filter((t) => AI_TOPICS.has(t));
  if (aiTopics.length) {
    score += Math.min(0.3, 0.1 * aiTopics.length);
    reasons.push(`AI topics: ${aiTopics.slice(0, 4).join(", ")}`);
  }
  if (repo.description && AI_WORDS.test(repo.description)) {
    score += 0.15;
    reasons.push("AI terms in description");
  }
  // Popularity, log-scaled: 100 stars ≈ 0.12, 1k ≈ 0.18, 10k ≈ 0.24, 100k = 0.3.
  if (repo.stargazers_count > 0) {
    score += Math.min(0.3, (Math.log10(repo.stargazers_count + 1) / 5) * 0.3);
    reasons.push(`${repo.stargazers_count} stars`);
  }
  const days = repo.pushed_at ? (now.getTime() - new Date(repo.pushed_at).getTime()) / 86_400_000 : Infinity;
  if (days <= 7) {
    score += 0.15;
    reasons.push("pushed in the last 7 days");
  } else if (days <= 30) {
    score += 0.1;
    reasons.push("pushed in the last 30 days");
  } else if (days <= 90) {
    score += 0.05;
    reasons.push("pushed in the last 90 days");
  }
  if (repo.license?.spdx_id && repo.license.spdx_id !== "NOASSERTION") {
    score += 0.05;
    reasons.push(`license ${repo.license.spdx_id}`);
  }

  score = Math.min(1, Math.round(score * 10000) / 10000);
  const isAi = aiTopics.length > 0 || reasons.includes("AI terms in description");
  return { score, reasons, eligible: isAi && score >= 0.35 };
}

export interface DiscoveryQuery {
  q: string;
  /** Pages of 100 to read, highest stars first. Known repos are skipped, so deeper pages are where new ones are. */
  pages: number;
}

/**
 * Search queries for new, active AI repos (2026-12-15 rework). Before, each query read only the 50
 * most-starred results, which were nearly all on the site already (about 1 new repo a day), and
 * only topic searches ran, so repos without GitHub topics (multica, hallmark, OpenJarvis) were
 * never seen. Now: deeper pages, more topics, a topic-free scan of fast-rising new repos, and
 * description keywords. Relevance scoring still decides what is AI.
 */
export function discoveryQueries(since: string): DiscoveryQuery[] {
  const active = `stars:>=200 pushed:>=${since} archived:false fork:false`;
  const fresh = `created:>=${since} stars:>=100 archived:false fork:false`;
  return [
    ...["llm", "ai-agents", "rag", "generative-ai", "local-llm", "stable-diffusion", "mcp", "ai-assistant"].map((t) => ({ q: `topic:${t} ${active}`, pages: 2 })),
    ...[
      "llm", "ai-agents", "ai", "generative-ai", "rag", "mcp", "mcp-server", "local-llm", "agent-skills", "claude-code", "codex",
      "ai-agent", "agentic-ai", "stable-diffusion", "comfyui", "ai-assistant", "voice-assistant", "whisper",
    ].map((t) => ({ q: `topic:${t} ${fresh}`, pages: 2 })),
    // No topic filter: every repo created in the window that got popular fast (up to GitHub's 1,000 cap).
    { q: `created:>=${since} stars:>=500 archived:false fork:false`, pages: 10 },
    // Established repos without topics, found by what their description says.
    ...['"Claude Code"', "Codex", '"coding agents"', '"coding agent"', '"agent skills"', '"AI agent"', "LLM"].map((k) => ({
      q: `${k} in:name,description stars:>=1000 pushed:>=${since} archived:false fork:false`,
      pages: 2,
    })),
  ];
}

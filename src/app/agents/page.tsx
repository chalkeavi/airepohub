import type { Metadata } from "next";
import { ProsePage } from "@/components/site/prose-page";

export const metadata: Metadata = {
  title: "AIRepoHub MCP server: use our catalog from your AI agent",
  description:
    "Connect Claude, Cursor, VS Code or any MCP client to AIRepoHub to search open-source AI repositories and get their install guides.",
  alternates: { canonical: "/agents" },
};

const ENDPOINT = "https://airepohub.dev/mcp";

function Code({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded-lg border border-border bg-surface p-4 font-mono text-[13px] leading-relaxed text-foreground">
      <code>{children}</code>
    </pre>
  );
}

const TOOLS: { name: string; what: string }[] = [
  { name: "search_repos", what: "Find repositories by keywords, category or language." },
  { name: "get_repo", what: "One repository's guide: summary, stats, features, costs, limitations, troubleshooting and install steps with their verification status." },
  { name: "top_repos", what: "The leaderboard, overall or per category (all time, weekly or monthly)." },
  { name: "trending_repos", what: "Repositories that gained the most stars in the last 7 days." },
  { name: "new_repos", what: "Repositories most recently added to AIRepoHub." },
  { name: "list_categories", what: "Category names and slugs for filtering." },
];

export default function AgentsPage() {
  return (
    <ProsePage
      title="Use AIRepoHub from your AI agent"
      intro="AIRepoHub has a free MCP server, so assistants like Claude, Cursor and VS Code can search our catalog and read our install guides directly."
    >
      <p>
        Server URL: <strong className="font-mono">{ENDPOINT}</strong>
      </p>
      <p>
        It&apos;s read-only, needs no account or API key, and uses the Streamable HTTP transport. Ask your assistant
        things like &ldquo;find a self-hosted tool for chatting with PDFs&rdquo; or &ldquo;how do I install Ollama on
        Linux?&rdquo; and it can answer from AIRepoHub, with a link to the page.
      </p>

      <h2>Connect it</h2>
      <p>
        <strong>Claude (claude.ai or the desktop app):</strong> Settings → Connectors → Add custom connector, then
        paste the server URL.
      </p>
      <p>
        <strong>Claude Code:</strong>
      </p>
      <Code>{`claude mcp add --transport http airepohub ${ENDPOINT}`}</Code>
      <p>
        <strong>Cursor</strong> (<span className="font-mono">~/.cursor/mcp.json</span>) and other clients that use an{" "}
        <span className="font-mono">mcpServers</span> file:
      </p>
      <Code>{`{
  "mcpServers": {
    "airepohub": { "url": "${ENDPOINT}" }
  }
}`}</Code>
      <p>
        <strong>VS Code</strong> (<span className="font-mono">.vscode/mcp.json</span>):
      </p>
      <Code>{`{
  "servers": {
    "airepohub": { "type": "http", "url": "${ENDPOINT}" }
  }
}`}</Code>
      <p>Clients that only run local (stdio) servers can bridge to it with mcp-remote:</p>
      <Code>{`npx -y mcp-remote ${ENDPOINT}`}</Code>

      <h2>Tools</h2>
      <ul>
        {TOOLS.map((t) => (
          <li key={t.name}>
            <strong className="font-mono">{t.name}</strong>: {t.what}
          </li>
        ))}
      </ul>

      <h2>What to expect</h2>
      <ul>
        <li>Only published AIRepoHub pages are available, not every repository on GitHub.</li>
        <li>
          Install steps come from each project&apos;s own documentation. Each guide says whether it was verified by a
          test run, is based on official docs, or is awaiting verification, so your assistant can tell you before
          running anything.
        </li>
        <li>Stars and rankings are updated once a day, and answers are cached for up to a few hours.</li>
        <li>There&apos;s a fair-use limit of about 60 tool calls per minute per client.</li>
      </ul>
    </ProsePage>
  );
}

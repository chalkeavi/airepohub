// AIRepoHub MCP server: Streamable HTTP at POST /mcp, answered by worker.ts before any Next.js code
// runs (decision #48). Stateless and read-only: no sessions, no SSE streams, no auth, no writes.
//
// Speaks both protocol eras:
// - legacy (2025-03-26 … 2025-11-25): `initialize` handshake, then tools/list and tools/call;
// - modern (2026-07-28): no handshake, protocol version in every request's `_meta` and the
//   MCP-Protocol-Version header, `server/discover`, `resultType` on results, Mcp-Method/Mcp-Name headers.
//
// Free-plan guards: tool answers are kept in the colo's Cache API (per tool + normalized arguments + deploy),
// each client IP gets a small per-isolate call budget, results are capped at 25 rows, and every query
// selects only the columns it returns.
//
// Pure logic with injected dependencies, so tests/mcp.test.ts runs it without workerd.

import { createCatalog, CatalogError, type CatalogConfig } from "./catalog";
import { TOOLS, TOOL_TTL, ToolInputError, isToolName, normalizeArgs, runTool } from "./tools";

export const MCP_PATH = "/mcp";
export const MODERN_VERSION = "2026-07-28";
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const SUPPORTED_VERSIONS = [MODERN_VERSION, ...LEGACY_VERSIONS];
const SERVER_INFO = { name: "airepohub", title: "AIRepoHub", version: "1.0.0", websiteUrl: "https://airepohub.dev/agents" };
const INSTRUCTIONS =
  "AIRepoHub is a catalog of open-source AI GitHub repositories with plain-English guides. Use search_repos to find tools for a task, " +
  "get_repo for one repository's guide and install steps, top_repos / trending_repos / new_repos to browse, list_categories for category slugs. " +
  "Install steps come from each project's own docs; report their verification status and link the page_url.";

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER = "io.modelcontextprotocol/serverInfo";

export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface McpDeps extends CatalogConfig {
  cache?: CacheLike;
  waitUntil?(promise: Promise<unknown>): void;
  /** Deployed version id: part of the cache key, so a deploy that changes a tool's output starts fresh. */
  version?: string;
  now?: () => Date;
  /** Tool calls allowed per client IP per minute in one isolate. */
  rateLimit?: number;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, authorization, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id",
  "access-control-max-age": "86400",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS, ...extra },
  });
}

const rpcError = (id: unknown, code: number, message: string, data?: unknown) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: data === undefined ? { code, message } : { code, message, data },
});

// --- per-isolate rate limit (best effort: isolates and colos don't share counts) ---------------------------

const WINDOW_MS = 60_000;
const buckets = new Map<string, { start: number; count: number }>();

export function resetMcpState(): void {
  buckets.clear();
}

/** Seconds to wait, or 0 when the call may go ahead. */
function rateLimited(ip: string, limit: number, now: number): number {
  if (buckets.size > 5000) buckets.clear();
  const b = buckets.get(ip);
  if (!b || now - b.start >= WINDOW_MS) {
    buckets.set(ip, { start: now, count: 1 });
    return 0;
  }
  b.count++;
  return b.count > limit ? Math.ceil((b.start + WINDOW_MS - now) / 1000) : 0;
}

// --- HTTP entry ----------------------------------------------------------------------------------------------

export async function handleMcpRequest(request: Request, deps: McpDeps): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method === "GET" || request.method === "HEAD") {
    // A person opening the URL in a browser gets the how-to page; MCP clients probing for an SSE stream get 405.
    if ((request.headers.get("accept") ?? "").includes("text/html")) {
      return new Response(null, { status: 302, headers: { location: "/agents", "cache-control": "public, max-age=3600" } });
    }
    return new Response("This MCP endpoint accepts POST only (stateless Streamable HTTP).", {
      status: 405,
      headers: { allow: "POST, OPTIONS", ...CORS },
    });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST, OPTIONS", ...CORS } });

  // DNS-rebinding guard from the spec. The server is public, read-only and uses no cookies, so any real web
  // origin may call it; a malformed Origin is refused.
  const origin = request.headers.get("origin");
  if (origin && origin !== "null" && !/^https?:\/\/[^/\s]+$/i.test(origin)) return json(rpcError(null, -32600, "Invalid Origin header"), 403);

  const text = await request.text();
  if (text.length > 64 * 1024) return json(rpcError(null, -32600, "Request too large"), 413);
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  if (Array.isArray(msg)) return json(rpcError(null, -32600, "Batch requests are not supported"), 400);
  if (!msg || typeof msg !== "object" || (msg as { jsonrpc?: unknown }).jsonrpc !== "2.0") {
    return json(rpcError(null, -32600, "Invalid Request"), 400);
  }
  const m = msg as { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
  // Notifications (no id) and stray responses from the client: accepted, nothing to answer.
  if (m.id === undefined || typeof m.method !== "string") {
    if (typeof m.method !== "string" && m.result === undefined && m.error === undefined) return json(rpcError(null, -32600, "Invalid Request"), 400);
    return new Response(null, { status: 202, headers: CORS });
  }
  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
  const meta = (params._meta && typeof params._meta === "object" ? params._meta : {}) as Record<string, unknown>;
  const headerVersion = request.headers.get("mcp-protocol-version");
  const bodyVersion = typeof meta[META_VERSION] === "string" ? (meta[META_VERSION] as string) : null;

  if (bodyVersion || m.method === "server/discover") {
    return handleModern(request, m.id, m.method, params, bodyVersion, headerVersion, deps);
  }
  return handleLegacy(request, m.id, m.method, params, headerVersion, deps);
}

// --- legacy era (initialize handshake) -------------------------------------------------------------------------

async function handleLegacy(
  request: Request,
  id: unknown,
  method: string,
  params: Record<string, unknown>,
  headerVersion: string | null,
  deps: McpDeps,
): Promise<Response> {
  if (method === "initialize") {
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const protocolVersion = (LEGACY_VERSIONS as readonly string[]).includes(requested) ? requested : LEGACY_VERSIONS[0];
    return json({
      jsonrpc: "2.0",
      id,
      result: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS },
    });
  }
  // After initialize, clients send the negotiated version on every request (absent = 2025-03-26 per spec).
  if (headerVersion && !(LEGACY_VERSIONS as readonly string[]).includes(headerVersion)) {
    return json(rpcError(id, -32600, `Unsupported MCP-Protocol-Version: ${headerVersion}`, { supported: SUPPORTED_VERSIONS, requested: headerVersion }), 400);
  }
  if (method === "ping") return json({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return json({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "tools/call") return callTool(request, id, params, deps, {});
  return json(rpcError(id, -32601, `Method not found: ${method}`), 200);
}

// --- modern era (2026-07-28, stateless) ------------------------------------------------------------------------

function decodeHeader(v: string | null): string | null {
  if (v === null) return null;
  const b64 = /^=\?base64\?(.*)\?=$/.exec(v);
  if (!b64) return v;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64[1]), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

async function handleModern(
  request: Request,
  id: unknown,
  method: string,
  params: Record<string, unknown>,
  bodyVersion: string | null,
  headerVersion: string | null,
  deps: McpDeps,
): Promise<Response> {
  const extra = { [META_SERVER]: SERVER_INFO };
  const version = bodyVersion ?? headerVersion;
  if (version !== MODERN_VERSION) {
    // A modern request naming a version we don't serve (including a legacy one without initialize).
    return json(rpcError(id, -32022, "Unsupported protocol version", { supported: [MODERN_VERSION, ...LEGACY_VERSIONS], requested: version }), 400);
  }
  const mismatch = (detail: string) => json(rpcError(id, -32020, `Header mismatch: ${detail}`), 400);
  if (headerVersion !== null && headerVersion !== version) return mismatch(`MCP-Protocol-Version ${headerVersion} does not match _meta ${version}`);
  const headerMethod = request.headers.get("mcp-method");
  if (headerMethod !== null && headerMethod !== method) return mismatch(`Mcp-Method ${headerMethod} does not match body ${method}`);
  if (method === "tools/call") {
    const headerName = decodeHeader(request.headers.get("mcp-name"));
    if (request.headers.has("mcp-name") && headerName !== params.name) return mismatch("Mcp-Name does not match params.name");
  }

  if (method === "server/discover") {
    return json({
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        supportedVersions: [MODERN_VERSION, ...LEGACY_VERSIONS],
        capabilities: { tools: {} },
        instructions: INSTRUCTIONS,
        ttlMs: 86_400_000,
        cacheScope: "public",
        _meta: extra,
      },
    });
  }
  if (method === "tools/list") {
    return json({ jsonrpc: "2.0", id, result: { resultType: "complete", tools: TOOLS, ttlMs: 86_400_000, cacheScope: "public", _meta: extra } });
  }
  if (method === "tools/call") return callTool(request, id, params, deps, { resultType: "complete", _meta: extra });
  return json(rpcError(id, -32601, `Method not found: ${method}`), 404);
}

// --- tools/call ----------------------------------------------------------------------------------------------------

function toolResult(payload: Record<string, unknown>, isError: boolean, extra: Record<string, unknown>) {
  return {
    ...extra,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError,
  };
}

async function callTool(
  request: Request,
  id: unknown,
  params: Record<string, unknown>,
  deps: McpDeps,
  extra: Record<string, unknown>,
): Promise<Response> {
  const name = params.name;
  if (!isToolName(name)) return json(rpcError(id, -32602, `Unknown tool: ${String(name)}`), 200);

  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  const wait = rateLimited(ip, deps.rateLimit ?? 60, (deps.now?.() ?? new Date()).getTime());
  if (wait) {
    return json(rpcError(id, -32000, `Rate limit: too many tool calls. Try again in ${wait} seconds.`), 429, { "retry-after": String(wait) });
  }

  let args: Record<string, unknown>;
  try {
    args = normalizeArgs(name, params.arguments);
  } catch (e) {
    if (e instanceof ToolInputError) return json({ jsonrpc: "2.0", id, result: toolResult({ error: e.message }, true, extra) });
    throw e;
  }

  const key = cacheKey(request.url, name, args, deps.version);
  const hit = deps.cache ? await deps.cache.match(key).catch(() => undefined) : undefined;
  if (hit) {
    const payload = (await hit.json()) as Record<string, unknown>;
    return json({ jsonrpc: "2.0", id, result: toolResult(payload, false, extra) }, 200, { "x-mcp-cache": "HIT" });
  }

  try {
    const payload = await runTool(createCatalog(deps), name, args);
    if (deps.cache) {
      const stored = new Response(JSON.stringify(payload), {
        headers: { "content-type": "application/json", "cache-control": `public, s-maxage=${TOOL_TTL[name]}` },
      });
      const put = deps.cache.put(key, stored).catch(() => undefined);
      if (deps.waitUntil) deps.waitUntil(put);
      else await put;
    }
    return json({ jsonrpc: "2.0", id, result: toolResult(payload, false, extra) }, 200, { "x-mcp-cache": "MISS" });
  } catch (e) {
    if (e instanceof ToolInputError || e instanceof CatalogError) {
      return json({ jsonrpc: "2.0", id, result: toolResult({ error: e.message }, true, extra) });
    }
    return json(rpcError(id, -32603, "Internal error"), 500);
  }
}

/** Cache API key for a tool answer: same origin as the request, never a path the site serves. */
export function cacheKey(requestUrl: string, tool: string, args: Record<string, unknown>, version = ""): Request {
  const url = new URL("/__mcp-cache/" + tool, requestUrl);
  for (const k of Object.keys(args).sort()) {
    const v = args[k];
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  if (version) url.searchParams.set("__v", version);
  return new Request(url.toString(), { method: "GET" });
}

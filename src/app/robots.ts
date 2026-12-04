import type { MetadataRoute } from "next";
import { absoluteUrl } from "@/lib/seo";

/**
 * SEO-tool crawlers (backlink/keyword indexes) bring no visitors and cost Worker requests and CPU on the
 * free plan, so they're asked to stay away (decision #45). Search engines (Googlebot, Bingbot, ...) and
 * AI search crawlers (OAI-SearchBot, PerplexityBot, ...) keep the default rule and stay allowed.
 */
export const BLOCKED_CRAWLERS = [
  "AhrefsBot",
  "AhrefsSiteAudit",
  "SemrushBot",
  "SiteAuditBot",
  "MJ12bot",
  "DotBot",
  "BLEXBot",
  "DataForSeoBot",
  "Barkrowler",
  "serpstatbot",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: ["/admin", "/api", "/search"] },
      { userAgent: BLOCKED_CRAWLERS, disallow: "/" },
    ],
    sitemap: absoluteUrl("/sitemap.xml"),
  };
}

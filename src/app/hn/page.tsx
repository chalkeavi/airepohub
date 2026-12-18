import type { Metadata } from "next";
import Link from "next/link";
import { getCategories, getDataAsOf, getRecentlyAdded } from "@/lib/data";
import { RepoCard } from "@/components/repo/repo-card";
import { SectionHeading } from "@/components/ui/section-heading";
import { EmptyState } from "@/components/ui/empty-state";
import { Flame } from "lucide-react";
import type { Category } from "@/lib/types";

export const metadata: Metadata = {
  title: "Hacker News — AI repositories discussed on HN",
  description: "Open-source AI projects that gained attention on Hacker News, linked to their discussions.",
  alternates: { canonical: "/hn" },
};

export const revalidate = 600;

export default async function HNPage() {
  const categories = await getCategories();
  const asOf = await getDataAsOf();
  const recent = await getRecentlyAdded(20);
  const catBySlug = new Map<string, Category>();
  for (const c of categories) catBySlug.set(c.slug, c);

  return (
    <div className="container-page pt-12">
      <SectionHeading
        id="hn"
        eyebrow="Hacker News"
        title="From Hacker News"
        description="Open-source AI projects that are being discussed on Hacker News. Discovery signal, not a quality rating — every repo is still reviewed before publication."
      />
      <p className="mt-2 max-w-xl text-[13px] text-muted-foreground">
        We scan HN&apos;s top, new and show stories for genuine GitHub repository links. A high HN score means the community is talking about it; we still check license, provenance and fit before publishing.
        {" "}<Link href="/about#rankings" className="font-medium text-accent hover:underline">How it works</Link>
      </p>

      {recent.length ? (
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {recent.map((r) => (
            <RepoCard
              key={r.slug}
              repo={r}
              category={catBySlug.get(r.categorySlugs[0])}
              meta={`Added ${formatDate(r.publishedAt)}`}
            />
          ))}
        </div>
      ) : (
        <EmptyState icon={Flame} title="No HN discoveries yet">
          We haven&apos;t published any repositories discovered via Hacker News yet. Check back after our next discovery run.
        </EmptyState>
      )}
    </div>
  );
}

function formatDate(iso: string | null): string {
  if (!iso) return "recently";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

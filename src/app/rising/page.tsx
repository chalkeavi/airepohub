import type { Metadata } from "next";
import Link from "next/link";
import { getCategories, getDataAsOf, getLeaderboards } from "@/lib/data";
import { Leaderboard } from "@/components/repo/leaderboard";
import { toLeaderboardData } from "@/components/repo/to-leaderboard-data";
import { SectionHeading } from "@/components/ui/section-heading";

export const metadata: Metadata = {
  title: "New and rising AI repositories",
  description: "The newest open-source AI projects gaining stars fast. Ranked by stars per day, minimum 2 days old and 25 stars.",
  alternates: { canonical: "/rising" },
};

export const revalidate = 600;

export default async function RisingPage() {
  const [categories, boards, asOf] = await Promise.all([getCategories(), getLeaderboards(), getDataAsOf()]);
  const risingBoard = boards.find((b) => b.period === "rising");

  return (
    <div className="container-page pt-12">
      <SectionHeading
        id="rising"
        eyebrow="New & Rising"
        title="New and rising"
        description="Repositories published in the last 60 days, ranked by stars per day. Minimum 2 days old and 25 stars."
      />
      <p className="mt-2 max-w-xl text-[13px] text-muted-foreground">
        A repo&apos;s age is measured from its first GitHub release or push. <Link href="/about#rankings" className="font-medium text-accent hover:underline">How rankings work</Link>
        {" "}— Stats as of {formatDate(asOf)}.
      </p>

      <div className="mt-8">
        <Leaderboard
          boards={risingBoard ? toLeaderboardData([risingBoard], categories, asOf) : []}
          categories={categories}
          defaultPeriod="rising"
        />
      </div>

      {!risingBoard || risingBoard.entries.length === 0 ? (
        <p className="mt-6 text-[13px] text-muted-foreground">
          New repositories appear here once they&apos;re published and have at least 25 stars over 2 days.
        </p>
      ) : null}
    </div>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

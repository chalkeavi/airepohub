import type { Metadata } from "next";
import Link from "next/link";
import { getCategories, getDataAsOf, getLeaderboards, getPublishedCount } from "@/lib/data";
import { Leaderboard } from "@/components/repo/leaderboard";
import { toLeaderboardData } from "@/components/repo/to-leaderboard-data";
import { SectionHeading } from "@/components/ui/section-heading";

export const metadata: Metadata = {
  title: "Trending today — AI repositories gaining stars in the last 24 hours",
  description: "The open-source AI repositories gaining the most stars today. Measured from our own daily snapshots, not from GitHub's lifetime count.",
  alternates: { canonical: "/today" },
};

export const revalidate = 600;

export default async function TodayPage() {
  const [categories, boards, asOf] = await Promise.all([getCategories(), getLeaderboards(), getDataAsOf()]);
  const todayBoard = boards.find((b) => b.period === "today");

  return (
    <div className="container-page pt-12">
      <SectionHeading
        id="today"
        eyebrow="24-hour delta"
        title="Today's trending"
        description="Repositories with the biggest single-day star growth, measured from our own daily snapshots."
      />
      <p className="mt-2 max-w-xl text-[13px] text-muted-foreground">
        <Link href="/about#rankings" className="font-medium text-accent hover:underline">How rankings work</Link>
        — This view uses the actual star counts we recorded yesterday and today. Stats as of {formatDate(asOf)}.
      </p>

      <div className="mt-8">
        <Leaderboard
          boards={toLeaderboardData(todayBoard ? [todayBoard] : [], categories, asOf)}
          categories={categories}
          defaultPeriod="today"
        />
      </div>

      {!todayBoard || todayBoard.entries.length === 0 ? (
        <p className="mt-6 text-[13px] text-muted-foreground">
          We need at least two days of snapshots to measure 24-hour growth. The first trending list appears after our daily job runs twice.
        </p>
      ) : null}
    </div>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

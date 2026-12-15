import type { Metadata } from "next";
import { PageHeader } from "@/components/jasonos/brand/page-header";
import { Banner } from "@/components/jasonos/brand/status";
import { TrafficDashboard } from "@/components/jasonos/traffic/traffic-dashboard";
import { getSiteTrafficView } from "@/lib/site-traffic/store";

export const metadata: Metadata = { title: "Traffic Dashboard | JasonOS" };
export const dynamic = "force-dynamic";

export default async function TrafficPage() {
  let error: string | null = null;
  let view = null;
  try {
    view = await getSiteTrafficView();
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }

  return (
    <main className="mx-auto max-w-[1280px] space-y-6 px-4 py-6">
      <PageHeader
        kicker="CoSA"
        title="Traffic Dashboard"
        description="Visitors on kupermanadvisors.com, theaiarchitectbook.com, and refactorsprint.com. The first two also show newsletter signups and worksheet downloads."
      />
      {error ? (
        <Banner rung={1}>Traffic could not be loaded: {error}</Banner>
      ) : view ? (
        <TrafficDashboard view={view} />
      ) : null}
    </main>
  );
}

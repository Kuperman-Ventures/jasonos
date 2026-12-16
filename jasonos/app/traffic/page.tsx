import type { Metadata } from "next";
import { PageHeader } from "@/components/jasonos/brand/page-header";
import { Banner } from "@/components/jasonos/brand/status";
import { TrafficDashboard } from "@/components/jasonos/traffic/traffic-dashboard";
import { addDaysYmd, etToday } from "@/lib/dates";
import { loadWatchPanel, type WatchPanel } from "@/lib/apollo-watch";
import { getSiteTrafficView, loadSiteProspects, type SiteProspect } from "@/lib/site-traffic/store";

export const metadata: Metadata = { title: "Traffic Dashboard | JasonOS" };
export const dynamic = "force-dynamic";

export default async function TrafficPage() {
  let error: string | null = null;
  let view = null;
  let prospects: SiteProspect[] = [];
  let watch: WatchPanel | null = null;
  let watchError: string | null = null;
  try {
    view = await getSiteTrafficView();
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  try {
    prospects = await loadSiteProspects(addDaysYmd(etToday(), -6));
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    error = error ? `${error} ${message}` : message;
  }
  try {
    watch = await loadWatchPanel();
  } catch (caught) {
    watchError = caught instanceof Error ? caught.message : String(caught);
  }

  return (
    <main className="mx-auto max-w-[1280px] space-y-6 px-4 py-6">
      <PageHeader
        kicker="CoSA"
        title="Traffic Dashboard"
        description="Visitors on Kuperman Advisors, the book, Refactor Sprint, Agency ToolBox, and College Dashboard. Newsletter signups and worksheet downloads show on the first two."
      />
      {error ? <Banner rung={1}>Traffic could not be loaded: {error}</Banner> : null}
      {watchError ? <Banner rung={1}>Apollo watch status could not be loaded: {watchError}</Banner> : null}
      {!error && view ? <TrafficDashboard view={view} prospects={prospects} watch={watch} /> : null}
    </main>
  );
}

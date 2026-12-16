import type { Metadata } from "next";
import { PageHeader } from "@/components/jasonos/brand/page-header";
import { Banner } from "@/components/jasonos/brand/status";
import { TrafficDashboard } from "@/components/jasonos/traffic/traffic-dashboard";
import { addDaysYmd, etToday } from "@/lib/dates";
import { loadWatchPanel, type WatchPanel } from "@/lib/apollo-watch";
import { checkAnalyticsAccess } from "@/lib/site-traffic/ga";
import type { AnalyticsAccess } from "@/lib/site-traffic/ga-rows";
import { getSiteTrafficView, loadSiteProspects, type SiteProspect } from "@/lib/site-traffic/store";

export const metadata: Metadata = { title: "Traffic Dashboard | JasonOS" };
export const dynamic = "force-dynamic";

export default async function TrafficPage() {
  let error: string | null = null;
  let view = null;
  let prospects: SiteProspect[] = [];
  let watch: WatchPanel | null = null;
  let watchError: string | null = null;
  let analytics: AnalyticsAccess | null = null;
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
    analytics = await checkAnalyticsAccess();
  } catch (caught) {
    analytics = {
      ok: false,
      permission: false,
      message: caught instanceof Error ? caught.message : String(caught),
      links: [],
    };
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
        description="Page views on Kuperman Advisors and the book, from Google Analytics. Visitors on Refactor Sprint, Agency ToolBox, and College Dashboard, from Vercel. Newsletter signups and worksheet downloads show on the first two."
      />
      {error ? <Banner rung={1}>Traffic could not be loaded: {error}</Banner> : null}
      {analytics && !analytics.ok ? (
        <Banner rung={1}>
          {analytics.message}
          {analytics.links.length ? (
            <>
              {" "}
              {analytics.links.map((link) => (
                <a key={link.href} href={link.href} className="underline" target="_blank" rel="noreferrer">
                  {link.label}
                </a>
              ))}
            </>
          ) : null}
        </Banner>
      ) : null}
      {watchError ? <Banner rung={1}>Apollo watch status could not be loaded: {watchError}</Banner> : null}
      {!error && view ? <TrafficDashboard view={view} prospects={prospects} watch={watch} /> : null}
    </main>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type SyncResponse = {
  ok?: boolean;
  upserted?: number;
  error?: string;
  sites?: Array<{ site: string; ok: boolean; rows: number; error?: string; warning?: string }>;
};

export function SiteTrafficSyncButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  async function sync() {
    if (pending) return;
    setPending(true);
    try {
      const response = await fetch("/api/cron/site-traffic", { method: "POST" });
      const body = (await response.json().catch(() => null)) as SyncResponse | null;
      if (!response.ok || !body?.ok) {
        const siteError = body?.sites?.find((site) => site.error)?.error;
        toast.error(body?.error || siteError || "Site traffic sync failed.");
        return;
      }
      const failed = body.sites?.filter((site) => !site.ok) ?? [];
      const warning = body.sites?.find((site) => site.warning)?.warning;
      if (failed.length) {
        toast.error(failed.map((site) => `${site.site}: ${site.error ?? "failed"}`).join(" "));
      } else {
        toast.success(`Synced site traffic (${body.upserted ?? 0} rows).`, {
          description: warning,
        });
      }
      router.refresh();
    } catch {
      toast.error("Couldn't reach the site traffic sync.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
      <div>
        <p className="text-sm font-semibold">Site traffic</p>
        <p className="text-sm text-[var(--jos-muted)]">
          Pull the last 7 days from Vercel Web Analytics into the Traffic Dashboard.
        </p>
      </div>
      <Button type="button" variant="outline" disabled={pending} onClick={() => void sync()}>
        {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
        Sync now
      </Button>
    </div>
  );
}

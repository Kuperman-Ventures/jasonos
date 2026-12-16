"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type SourceResult = {
  source: string;
  ok: boolean;
  upserted?: number;
  error?: string;
  note?: string;
  skipped?: string;
};

type SyncResponse = {
  ok?: boolean;
  upserted?: number;
  error?: string;
  sources?: SourceResult[];
  sites?: Array<{ site: string; ok: boolean; rows: number; error?: string; warning?: string }>;
};

export function SiteTrafficSyncButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [sources, setSources] = useState<SourceResult[] | null>(null);

  async function sync() {
    if (pending) return;
    setPending(true);
    try {
      const response = await fetch("/api/cron/site-traffic", { method: "POST" });
      const body = (await response.json().catch(() => null)) as SyncResponse | null;
      const next = body?.sources ?? [];
      setSources(next);
      const failed = next.filter((source) => source.error);
      if (!response.ok || failed.length) {
        toast.error(
          failed.map((source) => `${source.source}: ${source.error}`).join(" ") ||
            body?.error ||
            "Site traffic sync failed."
        );
      } else {
        toast.success(`Synced site traffic (${body?.upserted ?? 0} rows).`);
      }
      router.refresh();
    } catch {
      toast.error("Couldn't reach the site traffic sync.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="rounded-xl border bg-card px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">Site traffic</p>
          <p className="text-sm text-[var(--jos-muted)]">
            Pull visitors, custom events, contact form posts, and the Lossless list.
          </p>
        </div>
        <Button type="button" variant="outline" disabled={pending} onClick={() => void sync()}>
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          Sync now
        </Button>
      </div>
      {sources?.length ? (
        <ul className="mt-3 space-y-1 text-sm">
          {sources.map((source) => (
            <li key={source.source} className={source.error ? "text-destructive" : "text-[var(--jos-muted)]"}>
              {source.source}:{" "}
              {source.error ||
                source.skipped ||
                [source.note, `${source.upserted ?? 0} rows`].filter(Boolean).join(" ")}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
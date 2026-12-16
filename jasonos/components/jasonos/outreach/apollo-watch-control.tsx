"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  getApolloWatchStatus,
  stopWatchingOnApollo,
  watchOnApollo,
} from "@/lib/server-actions/apollo-watch";

export function ApolloWatchControl({
  contactId,
  name,
  domain,
}: {
  contactId?: string | null;
  name?: string | null;
  domain?: string | null;
}) {
  const [watchedSince, setWatchedSince] = useState<string | null | undefined>(undefined);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    getApolloWatchStatus({ contactId, name, domain }).then((status) => {
      if (!cancelled) setWatchedSince(status.watchedSince);
    });
    return () => {
      cancelled = true;
    };
  }, [contactId, name, domain]);

  if (!contactId && !name && !domain) return null;

  const run = (watch: boolean) => {
    startTransition(async () => {
      const result = watch
        ? await watchOnApollo({ contactId, name, domain })
        : await stopWatchingOnApollo({ contactId, name, domain });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setWatchedSince(result.status.watchedSince);
      toast.success(watch ? "Added to Website watch" : "Removed from Website watch");
    });
  };

  return (
    <div
      className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <span>
        {watchedSince === undefined
          ? "Checking Apollo…"
          : watchedSince
            ? `Watched on Apollo since ${formatWatchDate(watchedSince)}`
            : "Not watched"}
      </span>
      {watchedSince === undefined ? null : watchedSince ? (
        <button type="button" className="underline" disabled={pending} onClick={() => run(false)}>
          Stop watching
        </button>
      ) : (
        <button type="button" className="underline" disabled={pending} onClick={() => run(true)}>
          Watch on Apollo
        </button>
      )}
    </div>
  );
}

function formatWatchDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(parsed);
}

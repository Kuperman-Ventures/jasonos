import { recentWatchLog } from "@/lib/apollo-watch";

export async function ApolloWatchLog() {
  let entries: Awaited<ReturnType<typeof recentWatchLog>> = [];
  try {
    entries = await recentWatchLog(20);
  } catch (error) {
    return (
      <p className="text-sm text-muted-foreground">
        Apollo watch log could not be loaded: {error instanceof Error ? error.message : String(error)}
      </p>
    );
  }
  return (
    <section className="rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">Apollo Website watch</h2>
      <p className="mt-1 text-xs text-muted-foreground">The last 20 times a company was added or removed.</p>
      {entries.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No label changes yet.</p>
      ) : (
        <ul className="mt-3 space-y-2 text-sm">
          {entries.map((entry) => (
            <li key={`${entry.at}-${entry.company}-${entry.action}`} className="flex flex-wrap gap-x-2">
              <span className="text-muted-foreground">{formatWhen(entry.at)}</span>
              <span className="font-medium">{entry.company}</span>
              <span>{entry.action}</span>
              <span className="text-muted-foreground">{entry.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function formatWhen(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(parsed);
}

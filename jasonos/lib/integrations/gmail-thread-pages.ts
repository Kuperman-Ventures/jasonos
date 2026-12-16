/** Walk Gmail thread-list pages until the list ends or the page cap is hit. */

export async function collectGmailThreadPages<T>(opts: {
  maxPages: number;
  fetchPage: (
    pageToken?: string
  ) => Promise<{ threads?: T[] | null; nextPageToken?: string | null }>;
}): Promise<{ threads: T[]; truncated: boolean }> {
  const maxPages = Math.max(1, Math.floor(opts.maxPages));
  const threads: T[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < maxPages; page += 1) {
    const list = await opts.fetchPage(pageToken);
    if (list.threads?.length) threads.push(...list.threads);
    const next = list.nextPageToken?.trim();
    if (!next) return { threads, truncated: false };
    pageToken = next;
  }

  return { threads, truncated: true };
}

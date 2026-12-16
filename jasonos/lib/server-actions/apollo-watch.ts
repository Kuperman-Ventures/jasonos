"use server";

import { revalidatePath } from "next/cache";
import { watchContact, unwatchContact, watchStatusFor, requestWatch, requestUnwatch, type WatchStatus } from "@/lib/apollo-watch";
import { companyKey } from "@/lib/apollo-watch-rules";

export async function getApolloWatchStatus(input: {
  contactId?: string | null;
  name?: string | null;
  domain?: string | null;
}): Promise<WatchStatus> {
  try {
    return await watchStatusFor(input);
  } catch (error) {
    console.error("[apollo-watch] status", error instanceof Error ? error.message : String(error));
    return { name: input.name ?? "", domain: input.domain ?? null, watchedSince: null };
  }
}

export async function watchOnApollo(input: {
  contactId?: string | null;
  name?: string | null;
  domain?: string | null;
}): Promise<{ ok: true; status: WatchStatus } | { ok: false; error: string }> {
  try {
    if (input.contactId) await watchContact(input.contactId, "Watch on Apollo");
    else {
      const key = companyKey(input.domain, input.name);
      if (!key) return { ok: false, error: "This company needs a name or a website." };
      await requestWatch(
        { key, domain: input.domain ?? null, name: (input.name ?? "").trim() },
        "Watch on Apollo"
      );
    }
    revalidatePath("/traffic");
    revalidatePath("/outreach/firms");
    return { ok: true, status: await watchStatusFor(input) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function stopWatchingOnApollo(input: {
  contactId?: string | null;
  name?: string | null;
  domain?: string | null;
}): Promise<{ ok: true; status: WatchStatus } | { ok: false; error: string }> {
  try {
    if (input.contactId) await unwatchContact(input.contactId, "Stop watching");
    else {
      const key = companyKey(input.domain, input.name);
      if (!key) return { ok: false, error: "This company needs a name or a website." };
      await requestUnwatch(
        { key, domain: input.domain ?? null, name: (input.name ?? "").trim() },
        "Stop watching"
      );
    }
    revalidatePath("/traffic");
    revalidatePath("/outreach/firms");
    return { ok: true, status: await watchStatusFor(input) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collectGmailThreadPages } from "./gmail-thread-pages.ts";

describe("collectGmailThreadPages", () => {
  it("keeps reading until Gmail has no next page", async () => {
    const pages = [
      { threads: [{ id: "a" }, { id: "b" }], nextPageToken: "p2" },
      { threads: [{ id: "c" }], nextPageToken: null },
    ];
    const seen: Array<string | undefined> = [];
    const result = await collectGmailThreadPages({
      maxPages: 5,
      fetchPage: async (pageToken) => {
        seen.push(pageToken);
        return pages[seen.length - 1] ?? { threads: [] };
      },
    });
    assert.deepEqual(
      result.threads.map((thread) => thread.id),
      ["a", "b", "c"]
    );
    assert.equal(result.truncated, false);
    assert.deepEqual(seen, [undefined, "p2"]);
  });

  it("stops at the page cap and says the list was cut off", async () => {
    const result = await collectGmailThreadPages({
      maxPages: 1,
      fetchPage: async () => ({
        threads: [{ id: "newest" }],
        nextPageToken: "older",
      }),
    });
    assert.deepEqual(
      result.threads.map((thread) => thread.id),
      ["newest"]
    );
    assert.equal(result.truncated, true);
  });
});

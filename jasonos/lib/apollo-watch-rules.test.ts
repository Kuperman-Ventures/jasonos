import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  companiesNamedIn,
  companyKey,
  isClosingOutcome,
  isQueueIntent,
  isSentOutreach,
  isStale,
  pickAccount,
  wouldExceedCap,
} from "./apollo-watch-rules.ts";

describe("Apollo watch rules", () => {
  it("keys a company by its domain, then its name", () => {
    assert.equal(companyKey("https://www.Northwind.com/about", "Northwind"), "northwind.com");
    assert.equal(companyKey(null, "Northwind Labs"), "name:northwind labs");
    assert.equal(companyKey(null, "  "), null);
  });

  it("watches queue adds and sent email or LinkedIn, and closes on won, lost, or not a fit", () => {
    assert.equal(isQueueIntent("network_growth"), true);
    assert.equal(isQueueIntent("backrow"), false);
    assert.equal(isSentOutreach("email", "outbound"), true);
    assert.equal(isSentOutreach("linkedin", null), true);
    assert.equal(isSentOutreach("phone", "outbound"), false);
    assert.equal(isClosingOutcome("closed", null), true);
    assert.equal(isClosingOutcome("open", "Not a fit"), true);
    assert.equal(isClosingOutcome("replied", "thanks"), false);
  });

  it("stops at 150 accounts and treats 90 quiet days as stale", () => {
    assert.equal(wouldExceedCap(149, 1), false);
    assert.equal(wouldExceedCap(150, 1), true);
    assert.equal(isStale("2026-09-16T15:00:00.000Z", "2026-12-15"), true);
    assert.equal(isStale("2026-09-17T15:00:00.000Z", "2026-12-15"), false);
    assert.equal(isStale(null, "2026-12-15"), false);
  });

  it("matches an advisor card to the company it names, and prefers the longer name", () => {
    const matches = companiesNamedIn("Email Northwind Labs about the retainer", [
      { name: "Northwind", domain: "northwind.com" },
      { name: "Northwind Labs", domain: "labs.northwind.com" },
      { name: "Ace", domain: "ace.com" },
    ]);
    assert.deepEqual(matches.map((company) => company.name), ["Northwind Labs"]);
  });

  it("picks the account with the same domain and does not guess", () => {
    const hit = pickAccount(
      [
        { id: "other", name: "Other", domain: "other.com", organization_id: "org-other" },
        { id: "nw", name: "Northwind", domain: "www.northwind.com", organization_id: "org-nw" },
      ],
      "northwind.com",
      "Northwind"
    );
    assert.equal(hit?.id, "nw");
    assert.equal(hit?.organizationId, "org-nw");
    assert.equal(pickAccount([{ id: "x", name: "Someone else", domain: "else.com" }], "northwind.com", "Northwind"), null);
  });
});

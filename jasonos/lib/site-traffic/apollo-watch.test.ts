import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accountFromApi,
  accountFromContact,
  interpretVisitorResponse,
  mergeWatchAccounts,
  SEQUENCE_LABEL,
  WATCH_LABEL,
  type WatchAccount,
} from "./apollo.ts";

const account: WatchAccount = {
  apolloAccountId: "acc1",
  organizationId: "org1",
  name: "Northwind",
  domain: "northwind.com",
  industry: "Software",
  employeeCount: "40",
  labels: [WATCH_LABEL],
};

describe("Apollo watch accounts", () => {
  it("merges a labeled account with the same account from an active sequence", () => {
    const labeled = accountFromApi(
      {
        id: "acc1",
        organization_id: "org1",
        name: "Northwind",
        domain: "https://www.northwind.com/about",
        industry: "Software",
        estimated_num_employees: 40,
      },
      [WATCH_LABEL]
    );
    const sequenced = accountFromContact({
      account_id: "acc1",
      organization_id: "org1",
      account: { id: "acc1", name: "Northwind" },
    });
    assert.ok(labeled);
    assert.ok(sequenced);
    const [merged] = mergeWatchAccounts([labeled, sequenced]);
    assert.equal(merged.apolloAccountId, "acc1");
    assert.equal(merged.domain, "northwind.com");
    assert.equal(merged.employeeCount, "40");
    assert.deepEqual(merged.labels, [WATCH_LABEL, SEQUENCE_LABEL]);
  });

  it("stores a visit, including the top paths", () => {
    const verdict = interpretVisitorResponse(
      200,
      JSON.stringify({
        domain_aggregates: [
          {
            domain: "kupermanadvisors.com",
            total_visits: 3,
            first_visit: 20261208,
            last_visit: 20261215,
            top_5_paths: [
              { _id: "www.kupermanadvisors.com/pricing", total_visits: 2 },
              { _id: "kupermanadvisors.com", total_visits: 1 },
            ],
          },
        ],
      }),
      account,
      "2026-12-15"
    );
    assert.equal(verdict.kind, "hit");
    if (verdict.kind !== "hit") return;
    assert.equal(verdict.row.pagesViewed, 3);
    assert.equal(verdict.row.domain, "northwind.com");
    assert.equal(verdict.row.companyName, "Northwind");
    assert.equal(verdict.row.firstSeen, "2026-12-08T00:00:00.000Z");
    assert.deepEqual(verdict.row.topPaths, [
      { path: "/pricing", visits: 2 },
      { path: "/", visits: 1 },
    ]);
  });

  it("treats stats not found and an empty summary as no visit", () => {
    assert.equal(
      interpretVisitorResponse(404, '{"error":"stats not found"}', account, "2026-12-15").kind,
      "miss"
    );
    assert.equal(
      interpretVisitorResponse(200, '{"domain_aggregates":[]}', account, "2026-12-15").kind,
      "miss"
    );
  });

  it("stops on a rate limit and keeps any other error as a logged miss", () => {
    assert.deepEqual(interpretVisitorResponse(429, "slow down", account, "2026-12-15"), {
      kind: "stop",
      message: "Apollo rate limit",
    });
    const other = interpretVisitorResponse(500, "upstream", account, "2026-12-15");
    assert.equal(other.kind, "error");
  });
});

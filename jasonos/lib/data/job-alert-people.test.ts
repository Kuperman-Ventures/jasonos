import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeCompanyName } from "./job-alert-people.ts";

describe("normalizeCompanyName", () => {
  it("equates ADP, Inc. with adp", () => {
    assert.equal(normalizeCompanyName("ADP, Inc."), normalizeCompanyName("adp"));
  });

  it("equates Ayr Wellness with AYR Wellness", () => {
    assert.equal(
      normalizeCompanyName("Ayr Wellness"),
      normalizeCompanyName("AYR Wellness")
    );
  });

  it("equates Spencer Ogden Ltd with Spencer Ogden", () => {
    assert.equal(
      normalizeCompanyName("Spencer Ogden Ltd"),
      normalizeCompanyName("Spencer Ogden")
    );
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchKeywords } from "./job-alert-match.ts";

const CASES: { title: string; keyword: string; match: boolean }[] = [
  {
    title: "Senior Vice President Marketing",
    keyword: "SVP of Marketing",
    match: true,
  },
  {
    title: "Senior Vice President Marketing",
    keyword: "SVP, Marketing",
    match: true,
  },
  {
    title: "VP, Marketing & Growth",
    keyword: "VP, Marketing and Growth",
    match: true,
  },
  {
    title: "Head of Go-To-Market",
    keyword: "Head of GTM",
    match: true,
  },
  {
    title: "Chief Marketing Officer/ Global Head of Marketing",
    keyword: "CMO",
    match: true,
  },
  {
    title: "Head of Marketing Communications Branding - Solar Company",
    keyword: "Head of Marketing",
    match: true,
  },
  {
    title: "Personalization Product Manager - Vice President",
    keyword: "Vice President of Marketing",
    match: false,
  },
  {
    title: "Vice President, Professional Services Marketing",
    keyword: "VP, Marketing",
    match: false,
  },
  {
    title: "Outside Sales Representative",
    keyword: "Consultant",
    match: false,
  },
];

describe("matchKeywords", () => {
  for (const row of CASES) {
    it(`${row.match ? "matches" : "rejects"} “${row.keyword}” on “${row.title}”`, () => {
      const hits = matchKeywords(row.title, [row.keyword]);
      if (row.match) assert.deepEqual(hits, [row.keyword]);
      else assert.deepEqual(hits, []);
    });
  }
});

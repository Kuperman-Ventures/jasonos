import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractGoogleCards,
  extractLinkedInCards,
  parseSourceCards,
} from "./job-alert-sources.ts";

const LINKEDIN_SAMPLE = `Your job alert for Chief Marketing Officer in United States
Head of Marketing
Recruiting from Scratch
New York, NY
Fast growing
Apply with resume & profile
View job: https://www.linkedin.com/comm/jobs/view/4495601894/?trackingId=x

---------------------------------------------------------

Senior Vice President Marketing
HIRECLOUT
Louisville, CO
Top applicant
Apply with resume & profile
View job: https://www.linkedin.com/comm/jobs/view/4498631070/?trackingId=x

---------------------------------------------------------

Head of Marketing Communications Branding - Solar Company
Spencer Ogden
United States

1 connection
Apply with resume & profile
View job: https://www.linkedin.com/comm/jobs/view/4499275063/?trackingId=x

---------------------------------------------------------

See all jobs on LinkedIn: https://www.linkedin.com/comm/jobs/search-results/?keywords=x
`;

const GOOGLE_SAMPLE = `<a href="https://notifications.googleapis.com/email/redirect?t=CARD1"><table><tr>
<td aria-hidden=true><table><tr><td><img alt=Logo src=http://t1.gstatic.com/x></td></tr></table></td>
<td><div><span style="font-size: 16px;">Remote PE Value Creation &amp; Transformation Leader</span>
<div>CohnReznick</div><div><span>Chicago, IL, United States</span></div><div>via JobLeads</div>
<div><img alt="Time icon" src=x><span>Dec 7</span><img alt="Work icon" src=y><span>Full-time</span></div>
</div></td></tr></table></a>`;

const GOOGLE_LETTER_TILE_SAMPLE = `<a href="https://notifications.googleapis.com/email/redirect?t=CARD2"><table><tr>
<td aria-hidden=true><table><tr><td style="font-size: 28px;">P</td></tr></table></td>
<td><div><span style="font-size: 16px;">Senior CTV / Supply Partnerships</span>
<div>PWR-ADS</div><div><span>New York, NY, United States</span></div><div>via BeBee</div>
<div><img alt="Time icon" src=x><span>Nov 26</span><img alt="Work icon" src=y><span>Full-time</span></div>
</div></td></tr></table></a>`;

const GOOGLE_HEADER_ONLY = `
<a href="https://notifications.googleapis.com/email/redirect?t=HEADER">Google Job Alerts</a>
<a href="https://notifications.googleapis.com/email/redirect?t=EXPLORE">Explore jobs</a>
`;

describe("extractLinkedInCards", () => {
  it("parses three cards from the sample digest", () => {
    const cards = extractLinkedInCards(LINKEDIN_SAMPLE);
    assert.equal(cards.length, 3);
    assert.deepEqual(
      cards.map((c) => [c.title, c.company, c.location, c.parser]),
      [
        [
          "Head of Marketing",
          "Recruiting from Scratch",
          "New York, NY",
          "linkedin",
        ],
        [
          "Senior Vice President Marketing",
          "HIRECLOUT",
          "Louisville, CO",
          "linkedin",
        ],
        [
          "Head of Marketing Communications Branding - Solar Company",
          "Spencer Ogden",
          "United States",
          "linkedin",
        ],
      ]
    );
    assert.ok(cards[0]!.url?.includes("/jobs/view/4495601894"));
  });

  it("returns [] when there is no View job line", () => {
    assert.deepEqual(
      extractLinkedInCards("Head of Marketing\nSome Company\nNew York, NY\n"),
      []
    );
  });
});

describe("extractGoogleCards", () => {
  it("parses one card from the sample HTML", () => {
    const cards = extractGoogleCards(GOOGLE_SAMPLE);
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0], {
      title: "Remote PE Value Creation & Transformation Leader",
      company: "CohnReznick",
      location: "Chicago, IL, United States",
      compensation: null,
      url: null,
      parser: "google",
    });
  });

  it("parses a letter-tile card (no logo image)", () => {
    const cards = extractGoogleCards(GOOGLE_LETTER_TILE_SAMPLE);
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0], {
      title: "Senior CTV / Supply Partnerships",
      company: "PWR-ADS",
      location: "New York, NY, United States",
      compensation: null,
      url: null,
      parser: "google",
    });
  });

  it("ignores header and Explore jobs links without a via line", () => {
    assert.deepEqual(extractGoogleCards(GOOGLE_HEADER_ONLY), []);
  });
});

describe("parseSourceCards", () => {
  it("routes by sender", () => {
    assert.equal(
      parseSourceCards({
        from: "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>",
        plaintextBody: LINKEDIN_SAMPLE,
      }).length,
      3
    );
    assert.equal(
      parseSourceCards({
        from: "Google Jobs <notify-noreply@google.com>",
        htmlBody: GOOGLE_SAMPLE,
      }).length,
      1
    );
    assert.deepEqual(
      parseSourceCards({
        from: "alerts@indeed.com",
        htmlBody: GOOGLE_SAMPLE,
        plaintextBody: LINKEDIN_SAMPLE,
      }),
      []
    );
  });
});

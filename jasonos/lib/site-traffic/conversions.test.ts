import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  conversionRows,
  isNewsletterSignup,
  isWorksheetDownload,
  siteForRequest,
} from "./conversions.ts";

describe("site conversion counts", () => {
  it("splits the two marketing hosts and ignores everyone else", () => {
    assert.equal(siteForRequest("kupermanadvisors.com", "/"), "ka");
    assert.equal(siteForRequest("www.kupermanadvisors.com", "/speaking"), "ka");
    assert.equal(siteForRequest("theaiarchitectbook.com", "/worksheets"), "book");
    assert.equal(siteForRequest("www.theaiarchitectbook.com", "/"), "book");
    assert.equal(siteForRequest("kupermanadvisors.com", "/book"), "book");
    assert.equal(siteForRequest("refactorsprint.com", "/downloads/a.pdf"), null);
  });

  it("counts newsletter posts and worksheet PDF downloads, including quiet days", () => {
    assert.equal(
      isNewsletterSignup({
        requestMethod: "POST",
        httpStatus: 200,
        requestPath: "/api/newsletter",
      }),
      true
    );
    assert.equal(
      isWorksheetDownload({
        requestMethod: "GET",
        httpStatus: 200,
        requestPath: "/downloads/toolkit/AI-Architect-Toolkit-All.pdf",
      }),
      true
    );
    assert.equal(
      isWorksheetDownload({
        requestMethod: "GET",
        httpStatus: 200,
        requestPath: "/images/cover.webp",
      }),
      false
    );

    const rows = conversionRows(
      [
        {
          timestamp: "2026-12-15T15:00:00.000Z",
          requestHostname: "kupermanadvisors.com",
          requestMethod: "POST",
          httpStatus: 200,
          requestPath: "/api/newsletter",
        },
        {
          timestamp: "2026-12-15T16:00:00.000Z",
          requestHostname: "theaiarchitectbook.com",
          requestMethod: "GET",
          httpStatus: 200,
          requestPath: "/downloads/toolkit/AI-Architect-Toolkit-01.pdf",
        },
        {
          timestamp: "2026-12-15T16:00:01.000Z",
          requestHostname: "kupermanadvisors.com",
          requestMethod: "GET",
          httpStatus: 200,
          requestPath: "/downloads/toolkit/AI-Architect-Toolkit-All.pdf",
        },
      ],
      "2026-12-15"
    );
    const signup = rows.find(
      (row) => row.day === "2026-12-15" && row.site === "ka" && row.metric === "newsletter_signups"
    );
    const bookDownload = rows.find(
      (row) =>
        row.day === "2026-12-15" && row.site === "book" && row.metric === "worksheet_downloads"
    );
    const kaDownload = rows.find(
      (row) =>
        row.day === "2026-12-15" && row.site === "ka" && row.metric === "worksheet_downloads"
    );
    const quiet = rows.find(
      (row) => row.day === "2026-12-02" && row.site === "book" && row.metric === "newsletter_signups"
    );
    const inquiry = rows.find(
      (row) => row.day === "2026-12-15" && row.site === "ka" && row.metric === "inquiry"
    );
    assert.equal(signup?.value, 1);
    assert.equal(bookDownload?.value, 1);
    assert.equal(kaDownload?.value, 1);
    assert.equal(quiet?.value, 0);
    assert.equal(inquiry?.value, 0);
    assert.equal(rows.length, 14 * 2 * 3);
  });
});

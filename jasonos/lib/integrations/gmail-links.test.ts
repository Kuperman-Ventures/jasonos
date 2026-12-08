import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  gmailThreadUrl,
  normalizeGmailUrl,
} from "./gmail-links.ts";

const EXPECTED =
  "https://mail.google.com/mail/?authuser=jason@kupermanadvisors.com#all/1a25abc";

describe("gmailThreadUrl", () => {
  it("builds the authuser form with an unencoded @", () => {
    assert.equal(
      gmailThreadUrl("1a25abc", "jason@kupermanadvisors.com"),
      EXPECTED
    );
  });
});

describe("normalizeGmailUrl", () => {
  it("rewrites /mail/u/0/#inbox/… to the authuser form", () => {
    assert.equal(
      normalizeGmailUrl("https://mail.google.com/mail/u/0/#inbox/1a25abc"),
      EXPECTED
    );
  });

  it("rewrites /mail/u/<email>/#all/… to the authuser form", () => {
    assert.equal(
      normalizeGmailUrl(
        "https://mail.google.com/mail/u/jason%40kupermanadvisors.com/#all/1a25abc"
      ),
      EXPECTED
    );
  });

  it("rewrites /mail/#label/… to the authuser form", () => {
    assert.equal(
      normalizeGmailUrl("https://mail.google.com/mail/#label/Career/1a25abc"),
      EXPECTED
    );
  });

  it("leaves non-Gmail URLs unchanged", () => {
    assert.equal(
      normalizeGmailUrl("https://example.com/x"),
      "https://example.com/x"
    );
  });
});

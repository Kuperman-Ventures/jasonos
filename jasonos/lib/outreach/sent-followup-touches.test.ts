import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTouchesFromSentMailHits,
  externalIdForSentFollowupTouch,
  mergeSentMailHits,
  sentFollowupRecordToHit,
} from "./sent-followup-touches";
import type { SentMailHit } from "./sent-followups";

const hit = (overrides: Partial<SentMailHit> = {}): SentMailHit => ({
  threadId: "t1",
  messageId: "m1",
  subject: "I wrote a book!",
  sentAt: "2026-12-16T18:00:00.000Z",
  snippet: "Sharing the book",
  toLine: "Barbara",
  recipients: [{ name: "Barbara", email: "barbara@example.com" }],
  accountEmail: "jason@kupermanadvisors.com",
  ...overrides,
});

describe("externalIdForSentFollowupTouch", () => {
  it("keeps Advisors Gmail ids bare so outreach sync still dedupes", () => {
    assert.deepEqual(
      externalIdForSentFollowupTouch({
        accountEmail: "jason@kupermanadvisors.com",
        messageId: "abc123",
        contactId: "c1",
        firstMatched: true,
      }),
      { source: "gmail", external_id: "abc123" }
    );
    assert.deepEqual(
      externalIdForSentFollowupTouch({
        accountEmail: "jason@kupermanadvisors.com",
        messageId: "abc123",
        contactId: "c2",
        firstMatched: false,
      }),
      { source: "gmail", external_id: "abc123::c2" }
    );
  });

  it("prefixes personal Gmail message ids", () => {
    assert.deepEqual(
      externalIdForSentFollowupTouch({
        accountEmail: "jasonkuperman@gmail.com",
        messageId: "xyz",
        contactId: "c1",
        firstMatched: true,
      }),
      { source: "gmail", external_id: "gmail:xyz" }
    );
  });
});

describe("buildTouchesFromSentMailHits", () => {
  it("logs one outbound touch per matched contact", () => {
    const contacts = new Map([
      ["barbara@example.com", { id: "barbara" }],
      ["mitch@example.com", { id: "mitch" }],
    ]);
    const touches = buildTouchesFromSentMailHits(
      [
        hit({
          recipients: [
            { name: "Barbara", email: "barbara@example.com" },
            { name: "Stranger", email: "stranger@example.com" },
            { name: "Mitch", email: "mitch@example.com" },
          ],
        }),
      ],
      (email) => contacts.get(email.toLowerCase())
    );
    assert.equal(touches.length, 2);
    assert.equal(touches[0]?.contact_id, "barbara");
    assert.equal(touches[0]?.external_id, "m1");
    assert.equal(touches[0]?.direction, "outbound");
    assert.equal(touches[0]?.channel, "email");
    assert.equal(touches[1]?.contact_id, "mitch");
    assert.equal(touches[1]?.external_id, "m1::mitch");
    assert.match(touches[0]?.thread_url ?? "", /mail\.google\.com/);
  });

  it("skips sends with no JasonOS contact on the To/Cc line", () => {
    const touches = buildTouchesFromSentMailHits(
      [hit({ recipients: [{ name: "X", email: "x@example.com" }] })],
      () => undefined
    );
    assert.equal(touches.length, 0);
  });
});

describe("sentFollowupRecordToHit + mergeSentMailHits", () => {
  it("rebuilds a hit from a staged follow-up row", () => {
    const rebuilt = sentFollowupRecordToHit({
      account_email: "jason@kupermanadvisors.com",
      gmail_thread_id: "thread-9",
      gmail_message_id: "msg-9",
      subject: "Hello",
      recipients: [{ name: "Ada", email: "ada@example.com" }],
      to_line: "Ada",
      sent_at: "2026-12-16T12:00:00.000Z",
      snippet: "Hi",
      thread_url: null,
    });
    assert.equal(rebuilt.messageId, "msg-9");
    assert.equal(rebuilt.threadId, "thread-9");
  });

  it("keeps one row per account+message", () => {
    const merged = mergeSentMailHits([
      hit({ messageId: "m1", sentAt: "2026-12-16T10:00:00.000Z" }),
      hit({ messageId: "m1", sentAt: "2026-12-16T12:00:00.000Z", snippet: "later" }),
      hit({ messageId: "m2", threadId: "t2" }),
    ]);
    assert.equal(merged.length, 2);
    assert.equal(
      merged.find((row) => row.messageId === "m1")?.snippet,
      "later"
    );
  });
});

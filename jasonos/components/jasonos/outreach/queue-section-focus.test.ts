import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const queue = readFileSync(
  new URL("./three-column-queue-client.tsx", import.meta.url),
  "utf8"
);
const people = readFileSync(
  new URL("./people-client.tsx", import.meta.url),
  "utf8"
);

describe("queue band focus", () => {
  it("opens a focused list from the band name and collapses from a separate control", () => {
    const start = queue.indexOf("function ColumnUrgencySection");
    const end = queue.indexOf("function SectionFocusDialog");
    assert.ok(start >= 0 && end > start);
    const body = queue.slice(start, end);
    const openBtn = body.indexOf('aria-haspopup="dialog"');
    const chevron = body.indexOf("aria-expanded={!collapsed}");
    assert.ok(openBtn > 0, "band name opens a dialog");
    assert.ok(chevron > openBtn, "chevron is a later control");
    const openButtonEnd = body.indexOf("</button>", openBtn);
    assert.ok(openButtonEnd > openBtn && openButtonEnd < chevron);
    assert.match(
      body,
      /Open \$\{def\.label\} in \$\{columnTitle\} as a focused list/
    );
    assert.match(body, /onClick=\{onOpenFocus\}/);
    assert.doesNotMatch(body.slice(openBtn, openButtonEnd), /setCollapsed/);
  });

  it("keeps the contact card stacked on the focused list", () => {
    const start = queue.indexOf("<SectionFocusDialog");
    const end = queue.indexOf("</SectionFocusDialog>");
    assert.ok(start >= 0 && end > start);
    const body = queue.slice(start, end);
    assert.match(body, /\{focusedView \? contactModal : null\}/);
    assert.match(queue, /\{focusedView \? null : contactModal\}/);
  });

  it("names the focused list by band and column", () => {
    const start = queue.indexOf("function SectionFocusDialog");
    const end = queue.indexOf("function BandContactRow");
    assert.ok(start >= 0 && end > start);
    const body = queue.slice(start, end);
    assert.match(body, /\$\{band\.label\} · \$\{view\.columnTitle\}/);
    assert.match(body, /<DialogClose/);
    assert.match(body, /showRelationship=\{view\.showRelationship\}/);
  });
});

describe("people add contact", () => {
  it("opens the add-contact form from the People header", () => {
    const headerEnd = people.indexOf("Run Tier 1 Ranker");
    assert.ok(headerEnd > 0);
    const header = people.slice(0, headerEnd);
    assert.match(header, />\s*Add contact\s*</);
    assert.match(header, /setAddContactOpen\(true\)/);
    assert.match(people, /<ContactCreateModal/);
    assert.doesNotMatch(header, /global/);
  });
});

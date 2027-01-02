import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getEmailTemplate } from "./templates.ts";
import {
  buildDeterministicTemplateDraft,
  looksLikeBrokenTemplateFill,
  relationshipHistorySentence,
} from "./relationship.ts";

describe("relationshipHistorySentence", () => {
  it("rewrites college + never-worked-together notes without a fake workplace", () => {
    const s = relationshipHistorySentence(
      "Never worked together but went to college together and have not spoken since"
    );
    assert.match(s, /went to college together/i);
    assert.match(s, /never worked together/i);
    assert.doesNotMatch(s, /went to College together/);
    assert.doesNotMatch(s, /worked together back at/i);
  });

  it("names Vassar when present in the notes", () => {
    const s = relationshipHistorySentence(
      "Never worked together but went to Vassar College together and have not spoken since"
    );
    assert.match(s, /Vassar/);
    assert.match(s, /never worked together/i);
    assert.doesNotMatch(s, /worked together back at Never/i);
  });

  it("keeps the classic workplace frame for a short company token", () => {
    assert.equal(
      relationshipHistorySentence("TBWA"),
      "We worked together back at TBWA, which feels like several lifetimes ago now."
    );
  });
});

describe("looksLikeBrokenTemplateFill", () => {
  it("flags the Kristina-style splice", () => {
    assert.equal(
      looksLikeBrokenTemplateFill(
        "We worked together back at Never worked together but went to college together and have not spoken since, which feels like several lifetimes ago now."
      ),
      true
    );
  });

  it("allows a clean college line", () => {
    assert.equal(
      looksLikeBrokenTemplateFill(
        "We went to Vassar together and never worked together, which feels like several lifetimes ago now."
      ),
      false
    );
  });
});

describe("option-06 deterministic draft", () => {
  it("does not paste college notes after worked together back at", () => {
    const tmpl = getEmailTemplate("option-06-public-success");
    assert.ok(tmpl);
    assert.equal(tmpl.bodyTemplate.includes("back at {{sharedContext}}"), false);

    const draft = buildDeterministicTemplateDraft(tmpl, {
      name: "Kristina",
      era: "Vassar College",
      sharedContext:
        "Never worked together but went to college together and have not spoken since",
    });

    assert.equal(draft.subject, "From the Vassar College days");
    assert.match(draft.body, /Hi Kristina/);
    assert.doesNotMatch(draft.body, /worked together back at Never/i);
    assert.match(draft.body, /Vassar/);
    assert.match(draft.body, /never worked together/i);
    assert.equal(looksLikeBrokenTemplateFill(draft.body), false);
  });

  it("still uses the workplace frame for a short company name", () => {
    const tmpl = getEmailTemplate("option-06-public-success");
    assert.ok(tmpl);
    const draft = buildDeterministicTemplateDraft(tmpl, {
      name: "Alex",
      era: "TBWA",
      sharedContext: "TBWA",
    });
    assert.match(draft.body, /We worked together back at TBWA/);
  });
});

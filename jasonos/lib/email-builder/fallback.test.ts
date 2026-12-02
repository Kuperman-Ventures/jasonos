import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_ANSWERS } from "./model.ts";
import {
  buildFallbackDraft,
  detailSentence,
  rewriteFormNotesToRecipientVoice,
} from "./fallback.ts";
import { looksLikeFormVoice, looksLikePastedNotes } from "./polish.ts";

describe("rewriteFormNotesToRecipientVoice", () => {
  it("rewrites the Andrew / Ground Truth catch-up notes", () => {
    const out = rewriteFormNotesToRecipientVoice(
      "They bought Ground Truth - I reached out last in July but he did not respond"
    );
    assert.match(out, /Saw Ground Truth got acquired/i);
    assert.match(out, /didn't hear back/i);
    assert.doesNotMatch(out, /\bThey bought\b/);
    assert.doesNotMatch(out, /\bhe did not respond\b/i);
  });
});

describe("detailSentence", () => {
  it("does not paste third-person form notes", () => {
    const s = detailSentence(
      "They bought Ground Truth - I reached out last in July but he did not respond",
      "catchup"
    );
    assert.match(s, /Saw Ground Truth got acquired/i);
    assert.doesNotMatch(s, /\bThey bought\b/);
    assert.doesNotMatch(s, /\bhe did not respond\b/i);
    assert.equal(looksLikeFormVoice(s), false);
  });
});

describe("catch-up fallback draft", () => {
  it("weaves Omnicom + Ground Truth notes into recipient voice", () => {
    const draft = buildFallbackDraft(
      { name: "Andrew Smith", firm: "Omnicom" },
      {
        ...DEFAULT_ANSWERS,
        goals: ["catchup"],
        relationship: "Omnicom Group",
        detail:
          "They bought Ground Truth - I reached out last in July but he did not respond",
        lastSpoke: "months",
      }
    );

    assert.match(draft.body, /Hi Andrew/);
    assert.match(draft.body, /from our Omnicom Group days/);
    assert.match(draft.body, /Saw Ground Truth got acquired/i);
    assert.match(draft.body, /didn't hear back/i);
    assert.doesNotMatch(draft.body, /They bought Ground Truth/);
    assert.doesNotMatch(draft.body, /he did not respond/i);
    assert.equal(looksLikeFormVoice(draft.body), false);
    assert.equal(
      looksLikePastedNotes(draft.body, {
        ...DEFAULT_ANSWERS,
        goals: ["catchup"],
        relationship: "Omnicom Group",
        detail:
          "They bought Ground Truth - I reached out last in July but he did not respond",
      }),
      false
    );
  });
});

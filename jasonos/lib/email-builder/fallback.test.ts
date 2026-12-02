import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_ANSWERS } from "./model.ts";
import {
  buildFallbackDraft,
  detailHookFromNotes,
  detailSentence,
  stripInternalCrmNotes,
} from "./fallback.ts";
import { looksLikeFormVoice, looksLikePastedNotes } from "./polish.ts";

const andrewNotes =
  "They bought Ground Truth - I reached out last in July but he did not respond";

describe("stripInternalCrmNotes", () => {
  it("drops prior-outreach / no-reply briefing", () => {
    const out = stripInternalCrmNotes(andrewNotes);
    assert.match(out, /bought Ground Truth/i);
    assert.doesNotMatch(out, /reached out/i);
    assert.doesNotMatch(out, /did not respond/i);
  });
});

describe("detailHookFromNotes", () => {
  it("turns Andrew briefing into a short congrats hook, not a diary dump", () => {
    const s = detailHookFromNotes(andrewNotes, "catchup");
    assert.match(s, /Congrats on Ground Truth/i);
    assert.doesNotMatch(s, /reached out/i);
    assert.doesNotMatch(s, /hear back/i);
    assert.doesNotMatch(s, /They bought/i);
    assert.equal(looksLikeFormVoice(s), false);
  });
});

describe("detailSentence", () => {
  it("does not paste third-person form notes", () => {
    const s = detailSentence(andrewNotes, "catchup");
    assert.match(s, /Congrats on Ground Truth/i);
    assert.doesNotMatch(s, /\bThey bought\b/);
    assert.doesNotMatch(s, /\bhe did not respond\b/i);
    assert.equal(looksLikeFormVoice(s), false);
  });
});

describe("catch-up fallback draft", () => {
  it("uses Omnicom + Ground Truth as hooks, not pasted briefing", () => {
    const draft = buildFallbackDraft(
      { name: "Andrew Smith", firm: "Omnicom" },
      {
        ...DEFAULT_ANSWERS,
        goals: ["catchup"],
        relationship: "Omnicom Group",
        detail: andrewNotes,
        lastSpoke: "months",
      }
    );

    assert.match(draft.body, /Hi Andrew/);
    assert.match(draft.body, /from our Omnicom Group days/);
    assert.match(draft.body, /Congrats on Ground Truth/i);
    assert.doesNotMatch(draft.body, /They bought Ground Truth/);
    assert.doesNotMatch(draft.body, /he did not respond/i);
    assert.doesNotMatch(draft.body, /reached out/i);
    assert.doesNotMatch(draft.body, /didn't hear back/i);
    assert.equal(looksLikeFormVoice(draft.body), false);
    assert.equal(
      looksLikePastedNotes(draft.body, {
        ...DEFAULT_ANSWERS,
        goals: ["catchup"],
        relationship: "Omnicom Group",
        detail: andrewNotes,
      }),
      false
    );
  });
});

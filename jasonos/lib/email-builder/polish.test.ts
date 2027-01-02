import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_ANSWERS } from "./model.ts";
import {
  fixMidSentencePronounCaps,
  looksLikeFormVoice,
  looksLikePastedNotes,
  looksLikeUnwantedReintro,
  polishBuilderDraft,
} from "./polish.ts";

const note =
  "We worked together at Chiat/Day and have been in touch from time to time since then - including while I was OUTFRONT in the last 5 or 6 years";

describe("fixMidSentencePronounCaps", () => {
  it("lowercases We after because", () => {
    const body =
      "You came to mind because We worked together at Chiat/Day and have been in touch from time to time since then.";
    assert.equal(
      fixMidSentencePronounCaps(body),
      "You came to mind because we worked together at Chiat/Day and have been in touch from time to time since then."
    );
  });

  it("keeps We at the start of a sentence", () => {
    const body = "We overlapped at Chiat/Day.\n\nWould a short call work?";
    assert.equal(fixMidSentencePronounCaps(body), body);
  });
});

describe("looksLikeFormVoice", () => {
  it("flags third-person acquisition + no-reply form voice", () => {
    assert.equal(
      looksLikeFormVoice(
        "Wanted to check in from our Omnicom Group days. They bought Ground Truth - I reached out last in July but he did not respond."
      ),
      true
    );
  });

  it("flags CRM briefing dumped into the body", () => {
    assert.equal(
      looksLikeFormVoice(
        "Wanted to check in from our Omnicom Group days. Saw Ground Truth got acquired - I reached out in July and didn't hear back."
      ),
      true
    );
  });

  it("allows a short hook without CRM meta", () => {
    assert.equal(
      looksLikeFormVoice(
        "Wanted to check in from our Omnicom days. Congrats on Ground Truth - would be good to catch up when you have a window."
      ),
      false
    );
  });
});

describe("looksLikePastedNotes", () => {
  it("flags a long questionnaire note copied into the body", () => {
    const body = `Hi Russel,\n\nYou came to mind because ${note}.\n\n- Jason`;
    assert.equal(
      looksLikePastedNotes(body, {
        ...DEFAULT_ANSWERS,
        relationship: note,
      }),
      true
    );
  });

  it("flags Andrew-style form voice even when wording shifted slightly", () => {
    assert.equal(
      looksLikePastedNotes(
        "Hi Andrew,\n\nWanted to check in. They bought Ground Truth - I reached out last in July but he did not respond.\n\n- Jason",
        {
          ...DEFAULT_ANSWERS,
          detail:
            "They bought Ground Truth - I reached out last in July but he did not respond",
        }
      ),
      true
    );
  });

  it("flags reconnect dump with third-person ask", () => {
    const body = `Hi Andrew,

It's been too long. You've been on my mind lately. We know each other from our Omnicom Group days. They bought Ground Truth - I reached out last in July but he did not respond.

Looking to meet with him and see if I can play a role in the future of ground truth.

- Jason`;
    assert.equal(looksLikeFormVoice(body), true);
    assert.equal(
      looksLikePastedNotes(body, {
        ...DEFAULT_ANSWERS,
        goals: ["meeting"],
        relationship: "Omnicom Group",
        detail:
          "They bought Ground Truth - I reached out last in July but he did not respond",
        ask: "Looking to meet with him and see if I can play a role in the future of ground truth",
      }),
      true
    );
  });

  it("allows a short fact like a firm name", () => {
    const body =
      "Hi Russel,\n\nWe overlapped at Chiat/Day and stayed in touch, including the OUTFRONT years.\n\n- Jason";
    assert.equal(
      looksLikePastedNotes(body, {
        ...DEFAULT_ANSWERS,
        relationship: "Chiat/Day",
        detail: "OUTFRONT",
      }),
      false
    );
  });
});

describe("looksLikeUnwantedReintro", () => {
  it("flags the Andrew reintro + bio dump", () => {
    const body = `Hi Andrew,

We crossed paths at Omnicom a while back - Jason Kuperman. The Ground Truth acquisition caught my attention, and I wanted to reach out directly. I spent six years at Omnicom running digital across 16 APAC markets and then eight years at OUTFRONT leading a programmatic transformation.

Would you have 20-30 minutes in the next couple of weeks?

- Jason`;
    assert.equal(looksLikeUnwantedReintro(body), true);
    assert.equal(
      looksLikePastedNotes(body, { ...DEFAULT_ANSWERS, goals: ["meeting"] }, {
        banReintro: true,
      }),
      true
    );
  });

  it("flags soft reconnect + credential dump without full name", () => {
    const body = `Hi Andrew,

We crossed paths briefly through Omnicom, so I wanted to reconnect now that you've brought Ground Truth into the fold. That acquisition signals a clear direction, and it's one I've been close to - my background spans programmatic OOH, audience targeting, and AI-augmented GTM work, with a few years specifically in the location-intelligence space.

I'd welcome 20-30 minutes to hear where you're taking the combined business.

- Jason`;
    assert.equal(looksLikeUnwantedReintro(body), true);
  });

  it("allows a short follow-up without reintro", () => {
    const body = `Hi Andrew,

Wanted to bump my note on Ground Truth. Would you have 20-30 minutes to talk about where ZeroToOne is taking it?

- Jason`;
    assert.equal(looksLikeUnwantedReintro(body), false);
  });
});

describe("polishBuilderDraft", () => {
  it("drops hope-this-finds-you-well and fixes We", () => {
    const polished = polishBuilderDraft({
      subject: "Catching up",
      body: "Hi Russel,\n\nHope this finds you well. You came to mind because We worked together at Chiat/Day.\n",
    });
    assert.match(polished.body, /because we worked/);
    assert.doesNotMatch(polished.body, /hope this finds you well/i);
  });
});

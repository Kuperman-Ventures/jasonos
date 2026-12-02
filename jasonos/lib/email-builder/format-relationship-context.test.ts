import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  draftStanceFromRelationshipContext,
  formatRelationshipContextForPrompt,
  relationshipContextHasSignal,
} from "./format-relationship-context.ts";

describe("formatRelationshipContextForPrompt", () => {
  it("includes gmail + touches + brief as briefing blocks", () => {
    const text = formatRelationshipContextForPrompt({
      sources: [
        {
          source: "gmail",
          found: true,
          summary:
            "With this person: Jul 2025 Jason emailed about Ground Truth; no reply yet.",
        },
        { source: "hubspot", found: false },
      ],
      recentTouches: [
        {
          touched_at: "2025-07-12T15:00:00Z",
          channel: "gmail",
          direction: "outbound",
          brief: "Ground Truth intro note",
        },
      ],
      brief: {
        contactId: "c1",
        generatedAt: "2025-07-01T00:00:00Z",
        promptVersion: 1,
        sources: ["email"],
        summary: "Omnicom colleague; interested in Ground Truth.",
        helped: [],
        topics: [{ text: "Ground Truth", source: { type: "email", id: "1", date: "2025-07-01" } }],
        commitments: [
          {
            text: "Jason to follow up on Ground Truth",
            direction: "mine",
            status: "open",
            source: { type: "note", id: "2", date: "2025-07-12" },
          },
        ],
        remember: [],
        nextMove: {
          text: "Nudge on a short call about Ground Truth",
          tone: "yellow",
          jump: "log_touch",
        },
        stale: false,
      },
      stats: {
        meetingsHeld: 0,
        introsOffered: 0,
        introsMade: 0,
        daysSinceLastTouch: 40,
      },
    });

    assert.match(text, /JASONOS RELATIONSHIP CONTEXT/i);
    assert.match(text, /\[gmail\]/);
    assert.match(text, /Ground Truth/);
    assert.match(text, /\[jasonos_touches\]/);
    assert.match(text, /\[relationship_brief\]/);
    assert.match(text, /Open commitments:/);
    assert.match(text, /Topics:/);
    assert.match(text, /40 days since last touch/);
    assert.equal(
      relationshipContextHasSignal({
        sources: [{ source: "gmail", found: true, summary: "hi" }],
        recentTouches: [],
        brief: null,
        stats: null,
      }),
      true
    );
  });

  it("signals when only brief topics exist (no summary)", () => {
    assert.equal(
      relationshipContextHasSignal({
        sources: [],
        recentTouches: [],
        brief: {
          contactId: "c1",
          generatedAt: "2025-07-01T00:00:00Z",
          promptVersion: 1,
          sources: [],
          summary: null,
          helped: [],
          topics: [
            {
              text: "Ground Truth",
              source: { type: "email", id: "1", date: "2025-07-01" },
            },
          ],
          commitments: [],
          remember: [],
          nextMove: null,
          stale: false,
        },
        stats: null,
      }),
      true
    );
  });

  it("notes when no history exists", () => {
    const text = formatRelationshipContextForPrompt({
      sources: [],
      recentTouches: [],
      brief: null,
      stats: null,
    });
    assert.match(text, /No prior/i);
    assert.equal(
      relationshipContextHasSignal({
        sources: [],
        recentTouches: [],
        brief: null,
        stats: null,
      }),
      false
    );
  });
});

describe("draftStanceFromRelationshipContext", () => {
  it("marks Andrew-style prior outbound as follow_up", () => {
    const stance = draftStanceFromRelationshipContext({
      sources: [],
      recentTouches: [],
      brief: {
        contactId: "5e1d5c2c",
        generatedAt: "2026-12-02T19:08:08Z",
        promptVersion: 1,
        sources: ["email"],
        summary:
          "Jason sent one outbound email on 2026-07-31. No response or meeting is on record.",
        helped: [],
        topics: [
          {
            text: "Ground Truth",
            source: { type: "email", id: "1", date: "2026-07-31" },
          },
        ],
        commitments: [
          {
            text: "Jason reached out to Andrew; no reply recorded. Follow-up is on Jason.",
            direction: "mine",
            status: "open",
            source: { type: "email", id: "1", date: "2026-07-31" },
          },
        ],
        remember: [],
        nextMove: {
          text: "Send a short follow-up. Reference Ground Truth.",
          tone: "yellow",
          jump: "log_touch",
        },
        stale: false,
      },
      stats: null,
    });
    assert.equal(stance.stance, "follow_up");
    assert.match(stance.instructions, /NEVER reintroduce/i);
    assert.match(stance.instructions, /my background spans/i);
    assert.match(stance.instructions, /Wanted to bump my earlier note/i);
  });
});

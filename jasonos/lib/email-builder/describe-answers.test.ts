import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_ANSWERS, describeAnswers } from "./model.ts";

describe("describeAnswers", () => {
  it("labels free-text as private briefing, not email copy", () => {
    const text = describeAnswers({
      ...DEFAULT_ANSWERS,
      goals: ["meeting"],
      relationship: "Omnicom Group",
      detail:
        "They bought Ground Truth - I reached out last in July but he did not respond",
      ask: "Looking to meet with him and see if I can play a role in the future of ground truth",
    });
    assert.match(text, /PRIVATE BRIEFING/i);
    assert.match(text, /ask intent/i);
    assert.match(text, /Selected goals/i);
    assert.match(text, /Book a meeting|meeting/i);
  });
});

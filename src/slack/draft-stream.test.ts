import { describe, expect, it } from "vitest";
import {
  applySlackStreamDelta,
  createInitialSlackDraftState,
  DEFAULT_SLACK_STATUS_TEXT,
} from "./draft-stream.js";

describe("slack draft stream state", () => {
  it("replace mode prefers latest non-prefix full snapshot", () => {
    let state = createInitialSlackDraftState({ mode: "replace" });
    state = applySlackStreamDelta(state, "Hello", { mode: "replace" });
    state = applySlackStreamDelta(state, "Hello world", { mode: "replace" });
    state = applySlackStreamDelta(
      state,
      "A full replacement response that is longer",
      { mode: "replace" },
    );
    expect(state.sourceText).toBe("A full replacement response that is longer");
    expect(state.previewText).toBe("A full replacement response that is longer");
  });

  it("append mode keeps prior text and appends non-prefix chunks", () => {
    let state = createInitialSlackDraftState({ mode: "append" });
    state = applySlackStreamDelta(state, "Hello world", { mode: "append" });
    state = applySlackStreamDelta(state, "Replacement looking chunk", { mode: "append" });
    expect(state.sourceText).toBe("Hello worldReplacement looking chunk");
    expect(state.previewText).toBe("Hello worldReplacement looking chunk");
  });

  it("status_final mode keeps status preview while source grows", () => {
    let state = createInitialSlackDraftState({ mode: "status_final" });
    expect(state.previewText).toBe(DEFAULT_SLACK_STATUS_TEXT);
    state = applySlackStreamDelta(state, "Part 1", { mode: "status_final" });
    state = applySlackStreamDelta(state, "Part 2", { mode: "status_final" });
    expect(state.sourceText).toBe("Part 1Part 2");
    expect(state.previewText).toBe(DEFAULT_SLACK_STATUS_TEXT);
  });

  it("ignores regressive shorter snapshots", () => {
    let state = createInitialSlackDraftState({ mode: "replace" });
    state = applySlackStreamDelta(state, "hello world", { mode: "replace" });
    state = applySlackStreamDelta(state, "hello", { mode: "replace" });
    expect(state.sourceText).toBe("hello world");
  });
});

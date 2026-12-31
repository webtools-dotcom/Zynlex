import { describe, expect, it } from "vitest";
import { migratePins } from "./keybindings";

describe("migratePins", () => {
  it("gives existing users the default pins, keeping their own after them", () => {
    expect(migratePins({ overrides: {}, pinned: [] }, 1)).toEqual({
      overrides: {},
      pinned: ["screenshot.visible", "bugReport.copy", "color.pick"],
    });
    expect(migratePins({ pinned: ["snippet.a", "bugReport.copy"] }, 1)).toEqual({
      pinned: ["screenshot.visible", "color.pick", "snippet.a", "bugReport.copy"],
    });
  });

  it("turns the old whole-page button into the visible-area one, once", () => {
    expect(migratePins({ pinned: ["screenshot.full", "color.pick", "screenshot.visible"] }, 2)).toEqual({
      pinned: ["screenshot.visible", "color.pick"],
    });
  });

  it("leaves a current state alone", () => {
    expect(migratePins({ pinned: ["screenshot.full"] }, 3)).toEqual({ pinned: ["screenshot.full"] });
  });
});

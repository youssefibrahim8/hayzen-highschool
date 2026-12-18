import { describe, expect, it } from "vitest";
import { closePane, toggleSplit, type PaneSelection } from "./Panes";

describe("iPad split panes", () => {
  it("clears the right pane when closing the right side so reopening split view shows the picker", () => {
    const open: PaneSelection = { left: "notes", right: "slides", split: true, focus: "right" };
    const closed = closePane(open, "right");
    expect(closed).toEqual({ left: "notes", right: null, split: false, focus: "left" });

    const reopened = toggleSplit(closed, true);
    expect(reopened).toEqual({ left: "notes", right: null, split: true, focus: "right" });
  });

  it("moves right to left and clears right when closing the left side", () => {
    const open: PaneSelection = { left: "slides", right: "notes", split: true, focus: "left" };
    const closed = closePane(open, "left");
    expect(closed).toEqual({ left: "notes", right: null, split: false, focus: "left" });

    const reopened = toggleSplit(closed, true);
    expect(reopened).toEqual({ left: "notes", right: null, split: true, focus: "right" });
  });

  it("never duplicates the left document when toggling split view back on", () => {
    const same: PaneSelection = { left: "notes", right: "notes", split: false, focus: "left" };
    expect(toggleSplit(same, true)).toEqual({
      left: "notes",
      right: null,
      split: true,
      focus: "right",
    });
  });
});

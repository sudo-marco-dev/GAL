import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { TelestratorToolbar } from "../src/components/TelestratorToolbar";
import { TimelineScrubber } from "../src/components/TimelineScrubber";
import { StatTooltip } from "../src/components/StatTooltip";
import { toPreferredMapWebp } from "../src/lib/mapAssets";

describe("mapAssets WebP fallback helper", () => {
  it("converts built-in ingame, tactical, and v1 PNG paths to WebP", () => {
    expect(toPreferredMapWebp("/maps/tactical/standoff.png")).toBe("/maps/tactical/standoff.webp");
    expect(toPreferredMapWebp("/maps/ingame/raid.png")).toBe("/maps/ingame/raid.webp");
    expect(toPreferredMapWebp("/maps/v1/coastal.png")).toBe("/maps/v1/coastal.webp");
  });

  it("leaves thumbnail PNGs, custom uploads, and non-PNG URLs untouched", () => {
    expect(toPreferredMapWebp("/maps/standoff.png")).toBe("/maps/standoff.png");
    expect(toPreferredMapWebp("/api/maps/user/custom.png")).toBe("/api/maps/user/custom.png");
    expect(toPreferredMapWebp("blob:https://example.com/1234")).toBe("blob:https://example.com/1234");
  });
});

describe("StatTooltip touch interaction", () => {
  it("toggles open on tap and dismisses on Escape", () => {
    render(<StatTooltip label="K/D" tip="Kills divided by deaths" />);
    const trigger = screen.getByRole("button", { name: /K\/D/i });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});

describe("TelestratorToolbar mobile pill", () => {
  it("renders bottom pill for mobile and opens note sheet on Save tap", () => {
    const onSave = vi.fn();
    render(
      <TelestratorToolbar
        open
        tool="stroke"
        color="#facc15"
        canUndo
        canRedo={false}
        strokeCount={2}
        timeLabel="1:24"
        noteText="Rotate early"
        onSelectTool={vi.fn()}
        onSelectColor={vi.fn()}
        onUndo={vi.fn()}
        onRedo={vi.fn()}
        onClear={vi.fn()}
        onNoteTextChange={vi.fn()}
        onSaveAsNote={onSave}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId("telestrator-mobile-pill")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("telestrator-mobile-note-btn"));
    expect(screen.getByTestId("telestrator-note-sheet")).toBeInTheDocument();
  });
});

describe("TimelineScrubber touch pointer cleanup", () => {
  it("clears hover timestamp preview on touch pointerup", () => {
    render(
      <TimelineScrubber
        durationMs={120_000}
        timeMs={30_000}
        playing={false}
        speed={1}
        rounds={[]}
        events={[]}
        onTimeChange={vi.fn()}
        onTogglePlay={vi.fn()}
        onSpeedChange={vi.fn()}
        onJumpKillDelta={vi.fn()}
        onJumpRoundDelta={vi.fn()}
        onShareTimestamp={vi.fn()}
      />,
    );

    const canvas = screen.getByTestId("timeline-scrubber-canvas");
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 40,
      width: 200,
      height: 40,
      toJSON: () => ({}),
    });

    const makeTouchEvent = (type: "pointerdown" | "pointermove" | "pointerup", clientX: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(ev, {
        pointerId: { value: 1 },
        pointerType: { value: "touch" },
        clientX: { value: clientX },
      });
      return ev;
    };

    fireEvent(canvas, makeTouchEvent("pointerdown", 100));
    fireEvent(canvas, makeTouchEvent("pointermove", 100));
    expect(screen.getByText("01:00.0")).toBeInTheDocument();

    fireEvent(canvas, makeTouchEvent("pointerup", 100));
    expect(screen.queryByText("01:00.0")).not.toBeInTheDocument();
  });
});

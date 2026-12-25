import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React, { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrismDatePicker } from "../src/components/PrismDatePicker";
import { PrismDialogProvider, usePrismDialog } from "../src/components/PrismDialog";
import { PrismSelect } from "../src/components/PrismSelect";

const origInnerWidth = window.innerWidth;

function setViewportWidth(w: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: w,
  });
}

afterEach(() => {
  setViewportWidth(origInnerWidth);
});

describe("PrismSelect", () => {
  it("opens listbox, selects an option, and closes on Escape", async () => {
    const onChange = vi.fn();
    setViewportWidth(1280);

    render(
      <PrismSelect aria-label="Sort matches" value="date" onChange={onChange}>
        <option value="date">Date</option>
        <option value="map">Map</option>
        <option value="score">Score</option>
      </PrismSelect>,
    );

    const trigger = screen.getByRole("combobox", { name: "Sort matches" });
    expect(trigger).toHaveTextContent("Date");
    fireEvent.click(trigger);

    const listbox = await screen.findByRole("listbox", { name: "Sort matches" });
    expect(listbox).toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: "Map" }));
    expect(onChange).toHaveBeenCalledWith({ target: { value: "map", name: undefined } });

    await waitFor(() => {
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    });

    fireEvent.click(trigger);
    await screen.findByRole("listbox");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    });
  });

  it("renders search filter for large lists and handles optgroups", async () => {
    const onChange = vi.fn();
    setViewportWidth(1280);

    render(
      <PrismSelect aria-label="Select map" value="" onChange={onChange}>
        <option value="">All Maps</option>
        <optgroup label="Hardpoint">
          <option value="standoff">Standoff</option>
          <option value="raid">Raid</option>
          <option value="summit">Summit</option>
          <option value="takeoff">Takeoff</option>
          <option value="slums">Slums</option>
        </optgroup>
        <optgroup label="S&D">
          <option value="tunisia">Tunisia</option>
          <option value="coastal">Coastal</option>
          <option value="firing_range">Firing Range</option>
          <option value="express">Express</option>
          <option value="arsenal">Arsenal</option>
        </optgroup>
      </PrismSelect>,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Select map" }));
    const filter = await screen.findByRole("textbox", { name: "Filter options" });
    fireEvent.change(filter, { target: { value: "tun" } });

    expect(screen.getByRole("option", { name: "Tunisia" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Standoff" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: "Tunisia" }));
    expect(onChange).toHaveBeenCalledWith({ target: { value: "tunisia", name: undefined } });
  });

  it("renders mobile bottom sheet header and close button below 768px", async () => {
    setViewportWidth(390);
    render(
      <PrismSelect aria-label="Active team" sheetTitle="Switch team" value="lumi" onChange={vi.fn()}>
        <option value="lumi">[LUMI] LUMIELLE</option>
        <option value="ner">[NER] Nerious</option>
      </PrismSelect>,
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Active team" }));
    expect(await screen.findByText("Switch team")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close Switch team" })).toBeInTheDocument();
  });
});

describe("PrismDialog", () => {
  const Harness: React.FC = () => {
    const { confirm, prompt } = usePrismDialog();
    const [result, setResult] = useState("none");
    return (
      <div>
        <button
          type="button"
          onClick={async () => {
            const ok = await confirm({
              title: "Delete match",
              message: "Cannot be undone.",
              confirmLabel: "Delete",
              tone: "danger",
            });
            setResult(ok ? "confirmed" : "canceled");
          }}
        >
          Trigger confirm
        </button>
        <button
          type="button"
          onClick={async () => {
            const val = await prompt({
              title: "Edit note label",
              message: "Enter label",
              defaultValue: "Setup A",
              confirmLabel: "Save label",
            });
            setResult(val === null ? "prompt-canceled" : `prompt:${val}`);
          }}
        >
          Trigger prompt
        </button>
        <div data-testid="dialog-result">{result}</div>
      </div>
    );
  };

  it("resolves confirm true on action and false on cancel", async () => {
    render(
      <PrismDialogProvider>
        <Harness />
      </PrismDialogProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Trigger confirm" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(screen.getByTestId("dialog-result")).toHaveTextContent("confirmed");
    });

    fireEvent.click(screen.getByRole("button", { name: "Trigger confirm" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.getByTestId("dialog-result")).toHaveTextContent("canceled");
    });
  });

  it("resolves prompt value on submit and null on Escape", async () => {
    render(
      <PrismDialogProvider>
        <Harness />
      </PrismDialogProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Trigger prompt" }));
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "Mid Push" } });
    fireEvent.click(screen.getByRole("button", { name: "Save label" }));
    await waitFor(() => {
      expect(screen.getByTestId("dialog-result")).toHaveTextContent("prompt:Mid Push");
    });

    fireEvent.click(screen.getByRole("button", { name: "Trigger prompt" }));
    await screen.findByRole("alertdialog");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.getByTestId("dialog-result")).toHaveTextContent("prompt-canceled");
    });
  });
});

describe("PrismDatePicker", () => {
  it("emits selected ISO date, supports Today, and clears to empty string", async () => {
    setViewportWidth(1280);
    const onChange = vi.fn();

    render(
      <PrismDatePicker aria-label="From Date" value="2026-12-10" onChange={onChange} />,
    );

    const trigger = screen.getByRole("button", { name: "From Date" });
    expect(trigger).toHaveTextContent("Dec 10, 2026");

    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "From Date" });
    fireEvent.click(screen.getByRole("button", { name: "Dec 15, 2026" }));
    expect(onChange).toHaveBeenCalledWith({ target: { value: "2026-12-15", name: undefined } });

    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "From Date" });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onChange).toHaveBeenCalledWith({ target: { value: "", name: undefined } });

    const now = new Date();
    const expectedToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "From Date" });
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(onChange).toHaveBeenCalledWith({ target: { value: expectedToday, name: undefined } });
  });
});

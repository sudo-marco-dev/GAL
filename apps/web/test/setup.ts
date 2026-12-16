import { expect, afterEach, vi } from "vitest";
import * as matchers from "@testing-library/jest-dom/matchers";
import { cleanup } from "@testing-library/react";

expect.extend(matchers);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const noop = () => {};
const mockGradient = { addColorStop: noop };

const createMock2DContext = (): Partial<CanvasRenderingContext2D> => {
  const base: Record<string, unknown> = {
    fillStyle: "#000",
    strokeStyle: "#000",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    filter: "none",
    imageSmoothingEnabled: true,
    lineWidth: 1,
    lineCap: "round",
    lineJoin: "round",
    font: "12px monospace",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowBlur: 0,
    shadowColor: "transparent",
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    rect: noop,
    roundRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    clip: noop,
    stroke: noop,
    fill: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    save: noop,
    restore: noop,
    scale: noop,
    translate: noop,
    rotate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    setLineDash: noop,
    getLineDash: () => [],
    createLinearGradient: () => mockGradient,
    createRadialGradient: () => mockGradient,
    createConicGradient: () => mockGradient,
    createPattern: () => null,
    measureText: (text: string) => ({ width: text.length * 6 } as TextMetrics),
  };

  return new Proxy(base, {
    get(target, prop) {
      if (typeof prop === "string" && prop in target) {
        return target[prop];
      }
      return noop;
    },
  }) as unknown as Partial<CanvasRenderingContext2D>;
};

Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
  writable: true,
  configurable: true,
  value: vi.fn(() => createMock2DContext()),
});

if (typeof URL.createObjectURL !== "function") {
  URL.createObjectURL = vi.fn(() => "blob:mock-url");
}
if (typeof URL.revokeObjectURL !== "function") {
  URL.revokeObjectURL = vi.fn();
}

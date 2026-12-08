import { describe, expect, it } from "vitest";
import { buildDynamicSignature, DYNSIG_FORMAT } from "@/libs/dynamic-signature";

const group = (points: { x: number; y: number; time: number; pressure: number }[]) =>
  ({ points, dotSize: 0, minWidth: 1, maxWidth: 2, penColor: "#000", velocityFilterWeight: 0.7, compositeOperation: "source-over" }) as never;

describe("buildDynamicSignature", () => {
  it("convierte los trazos a [x, y, t, p] con t relativo al primer punto y presión acotada", () => {
    const data = buildDynamicSignature(
      [
        group([
          { x: 10.123, y: 20.456, time: 1000, pressure: 0.5 },
          { x: 11, y: 21, time: 1016, pressure: 1.4 },
        ]),
        group([{ x: 30, y: 40, time: 1500, pressure: Number.NaN }]),
      ],
      { width: 480, height: 160, devicePixelRatio: 2 },
      "pen",
      new Date("2026-12-07T00:00:00Z"),
    );
    expect(data).toEqual({
      format: DYNSIG_FORMAT,
      canvas: { width: 480, height: 160, devicePixelRatio: 2 },
      pointerType: "pen",
      strokes: [{ points: [[10.12, 20.46, 0, 0.5], [11, 21, 16, 1]] }, { points: [[30, 40, 500, 0]] }],
      capturedAt: "2026-12-07T00:00:00.000Z",
    });
  });

  it("sin trazos no hay firma dinámica", () => {
    expect(buildDynamicSignature([], { width: 1, height: 1, devicePixelRatio: 1 }, "mouse")).toBeNull();
  });
});

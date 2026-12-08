import { describe, expect, it } from "vitest";

import { applySelection, EMPTY_SELECTION, pruneSelection } from "@/libs/selection";

const ids = ["a", "b", "c", "d", "e"];
const sel = (s: { selected: ReadonlySet<string> }) => [...s.selected].sort();

describe("applySelection", () => {
  it("un clic deja solo ese elemento", () => {
    const s = applySelection({ selected: new Set(["a", "b"]), anchor: "a" }, ids, "c", {});
    expect(sel(s)).toEqual(["c"]);
    expect(s.anchor).toBe("c");
  });

  it("Ctrl/Cmd o la casilla agregan y quitan", () => {
    let s = applySelection(EMPTY_SELECTION, ids, "a", { toggle: true });
    s = applySelection(s, ids, "c", { toggle: true });
    expect(sel(s)).toEqual(["a", "c"]);
    s = applySelection(s, ids, "a", { toggle: true });
    expect(sel(s)).toEqual(["c"]);
  });

  it("Mayús selecciona el rango desde el ancla, en cualquier dirección", () => {
    let s = applySelection(EMPTY_SELECTION, ids, "d", {});
    s = applySelection(s, ids, "b", { range: true });
    expect(sel(s)).toEqual(["b", "c", "d"]);
    expect(s.anchor).toBe("d");
    s = applySelection(s, ids, "e", { range: true });
    expect(sel(s)).toEqual(["d", "e"]);
  });

  it("Ctrl + Mayús suma el rango a lo que ya había", () => {
    let s = applySelection(EMPTY_SELECTION, ids, "a", { toggle: true });
    s = applySelection(s, ids, "d", { toggle: true });
    s = applySelection(s, ids, "e", { toggle: true, range: true });
    expect(sel(s)).toEqual(["a", "d", "e"]);
  });

  it("sin ancla, Mayús se comporta como un clic", () => {
    const s = applySelection(EMPTY_SELECTION, ids, "c", { range: true });
    expect(sel(s)).toEqual(["c"]);
  });
});

describe("pruneSelection", () => {
  it("quita lo que ya no se ve y conserva la misma referencia si nada cambia", () => {
    const state = { selected: new Set(["a", "z"]), anchor: "z" };
    const pruned = pruneSelection(state, ids);
    expect(sel(pruned)).toEqual(["a"]);
    expect(pruned.anchor).toBeNull();
    const same = { selected: new Set(["a"]), anchor: "a" };
    expect(pruneSelection(same, ids)).toBe(same);
  });
});

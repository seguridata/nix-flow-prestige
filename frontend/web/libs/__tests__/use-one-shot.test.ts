import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useOneShot } from "@/libs/use-one-shot";

describe("useOneShot", () => {
  it("take devuelve el valor una sola vez y lo borra", () => {
    const { result } = renderHook(() => useOneShot<string>());
    act(() => result.current.put("secreto"));
    expect(result.current.take()).toBe("secreto");
    expect(result.current.take()).toBeUndefined();
  });

  it("sin put no hay nada que tomar", () => {
    const { result } = renderHook(() => useOneShot<string>());
    expect(result.current.take()).toBeUndefined();
  });

  it("un nuevo put reemplaza el valor anterior", () => {
    const { result } = renderHook(() => useOneShot<number>());
    act(() => result.current.put(1));
    act(() => result.current.put(2));
    expect(result.current.take()).toBe(2);
  });

  it("put y take son estables entre renders (no obligan a rearmar la mutación)", () => {
    const { result, rerender } = renderHook(() => useOneShot<string>());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
